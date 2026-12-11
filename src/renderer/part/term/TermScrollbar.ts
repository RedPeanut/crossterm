import type { Terminal } from 'xterm';
import { IDisposable } from '../../../common/base/lifecycle';
import { $, _addEventListener } from '../../util/dom';

/** 터미널 밖으로 나가거나 마지막 스크롤 이후 스크롤바가 사라지기까지의 시간(ms). 터미널 위에 있으면 계속 보인다. */
const hideDelay = 800;
/** 스크롤백이 아무리 길어도 잡을 수 있도록 보장하는 슬라이더 최소 높이(px). */
const minSliderHeight = 20;

/**
 * xterm 5.2의 네이티브 스크롤바를 대신해서 보이는 오버레이 스크롤바.
 *
 * 스크롤 자체(휠, 키보드, 선택 드래그)는 xterm이 그대로 처리하고, 여기서는 보이는 막대만 그린다.
 * 네이티브 스크롤바는 css에서 투명하게만 만들고 폭(거터)은 남겨 둔다.
 * xterm이 그 폭을 재서 열 수를 계산하므로(0이면 15px로 폴백), 폭을 없애면 마지막 열이 어긋난다.
 * 이 오버레이는 그 거터 위에 올라간다.
 */
export class TermScrollbar implements IDisposable {

  private readonly element: HTMLElement;
  private readonly slider: HTMLElement;
  private readonly disposables: IDisposable[] = [];

  private pendingFrame: number | undefined;
  private hideTimeout: number | undefined;

  private hovering = false;
  /** 드래그 시작 시점의 포인터 Y와 viewportY. 드래그 중이 아니면 undefined. */
  private drag: { pointerY: number; viewportY: number } | undefined;

  /**
   * @param container 스크롤바를 붙일 컨테이너. `position: relative | absolute`여야 한다.
   * @param xterm `open()`이 끝난 터미널.
   */
  constructor(private readonly container: HTMLElement, private readonly xterm: Terminal) {
    this.element = $('.scrollbar.invisible');
    this.slider = $('.slider');
    this.element.appendChild(this.slider);
    container.appendChild(this.element);

    const onChange = () => this.scheduleUpdate(true);
    this.disposables.push(
      xterm.onScroll(onChange),
      xterm.onWriteParsed(() => this.scheduleUpdate(false)), // 출력만으로는 보이지 않게 한다
      xterm.onResize(() => this.scheduleUpdate(false)),
      xterm.buffer.onBufferChange(() => this.scheduleUpdate(false)),
    );

    // 휠 스크롤은 xterm 5.x의 onScroll이 놓치는 경우가 있어 viewport의 DOM 이벤트로 보강한다.
    const viewport = xterm.element?.querySelector('.xterm-viewport');
    if (viewport) {
      this.disposables.push(_addEventListener(viewport, 'scroll', onChange));
    }

    this.disposables.push(
      // 터미널(컨테이너) 위에 마우스가 있는 동안에는 스크롤바를 계속 보여준다.
      // 스크롤바는 컨테이너의 자식이라 둘 사이를 오가도 leave가 발생하지 않는다.
      _addEventListener(container, 'pointerenter', () => { this.hovering = true; this.show(); }),
      _addEventListener(container, 'pointerleave', () => { this.hovering = false; this.scheduleHide(); }),
      _addEventListener(this.element, 'pointerdown', (e: PointerEvent) => this.onTrackPointerDown(e)),
      _addEventListener(this.slider, 'pointerdown', (e: PointerEvent) => this.onSliderPointerDown(e)),
      _addEventListener(this.slider, 'pointermove', (e: PointerEvent) => this.onSliderPointerMove(e)),
      _addEventListener(this.slider, 'pointerup', (e: PointerEvent) => this.onSliderPointerUp(e)),
      _addEventListener(this.slider, 'lostpointercapture', () => this.endDrag()),
    );

    this.scheduleUpdate(false);
  }

  /**
   * 컨테이너 크기나 표시 여부가 바뀌었을 때 다시 계산한다.
   * 숨겨진 탭(`display: none`)에서는 트랙 높이가 0이라 계산을 건너뛰므로, 다시 보일 때 호출해야 한다.
   */
  layout(): void {
    this.scheduleUpdate(false);
  }

  /** 여러 이벤트가 한 프레임에 몰려도 계산은 다음 프레임에 한 번만 한다. */
  private scheduleUpdate(reveal: boolean): void {
    if (reveal) this.show();
    if (this.pendingFrame !== undefined) return;
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = undefined;
      this.update();
    });
  }

  /** 슬라이더의 크기와 위치를 버퍼 상태에 맞춘다. */
  private update(): void {
    const buffer = this.xterm.buffer.active;
    const rows = this.xterm.rows;
    const total = buffer.length;

    // 스크롤할 내용이 없거나 alt 버퍼(vim, less 등)면 스크롤바가 의미 없다.
    const scrollable = total > rows && buffer.type === 'normal';
    this.element.classList.toggle('disabled', !scrollable);
    if (!scrollable) return;

    const trackHeight = this.element.clientHeight;
    if (trackHeight === 0) return; // 숨겨진 탭

    const sliderHeight = this.sliderHeight(trackHeight);
    const maxViewportY = total - rows;
    const top = (trackHeight - sliderHeight) * Math.min(buffer.viewportY, maxViewportY) / maxViewportY;

    this.slider.style.height = `${sliderHeight}px`;
    this.slider.style.transform = `translateY(${top}px)`;
  }

  private sliderHeight(trackHeight: number): number {
    const ratio = this.xterm.rows / this.xterm.buffer.active.length;
    return Math.min(trackHeight, Math.max(minSliderHeight, Math.round(trackHeight * ratio)));
  }

  private show(): void {
    this.element.classList.remove('invisible', 'fade');
    this.scheduleHide();
  }

  private scheduleHide(): void {
    clearTimeout(this.hideTimeout);
    this.hideTimeout = window.setTimeout(() => {
      if (this.hovering || this.drag) return; // 터미널 위에 있거나 잡고 있는 동안에는 유지
      this.element.classList.add('invisible', 'fade');
    }, hideDelay);
  }

  /** 트랙(슬라이더 바깥) 클릭: 클릭한 쪽으로 한 페이지 넘긴다. */
  private onTrackPointerDown(e: PointerEvent): void {
    if (e.button !== 0 || e.target !== this.element) return;
    e.preventDefault(); // 터미널 포커스/선택을 건드리지 않는다

    const sliderRect = this.slider.getBoundingClientRect();
    this.xterm.scrollPages(e.clientY < sliderRect.top ? -1 : 1);
  }

  private onSliderPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    this.slider.setPointerCapture(e.pointerId);
    this.drag = { pointerY: e.clientY, viewportY: this.xterm.buffer.active.viewportY };
    this.element.classList.add('active');
  }

  /** 포인터가 움직인 픽셀을 줄 수로 환산해서 스크롤한다. */
  private onSliderPointerMove(e: PointerEvent): void {
    if (!this.drag) return;

    const trackHeight = this.element.clientHeight;
    const movable = trackHeight - this.sliderHeight(trackHeight);
    if (movable <= 0) return;

    const maxViewportY = this.xterm.buffer.active.length - this.xterm.rows;
    const delta = (e.clientY - this.drag.pointerY) * maxViewportY / movable;
    const line = Math.max(0, Math.min(maxViewportY, Math.round(this.drag.viewportY + delta)));
    this.xterm.scrollToLine(line);
  }

  private onSliderPointerUp(e: PointerEvent): void {
    if (this.slider.hasPointerCapture(e.pointerId)) {
      this.slider.releasePointerCapture(e.pointerId);
    }
    this.endDrag();
  }

  private endDrag(): void {
    if (!this.drag) return;
    this.drag = undefined;
    this.element.classList.remove('active');
    this.scheduleHide();
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    if (this.pendingFrame !== undefined) cancelAnimationFrame(this.pendingFrame);
    this.pendingFrame = undefined;
    clearTimeout(this.hideTimeout);
    this.hideTimeout = undefined;
    this.element.remove();
  }
}
