import { $, _addEventListener } from "../../util/dom";
// import { RenderTerminalItem } from "../../../common/Types";
import { Tab } from "./Tab";
import { Group } from "../../Types";
import { Disposable } from '../../../common/base/lifecycle';
import { renderer } from "../..";

export class Tabs extends Disposable {
  parent: HTMLElement;
  element: HTMLElement;

  group: Group;
  tabs: Tab[];

  scrollable: HTMLElement;
  scrollbar_h: HTMLElement;
  slider: HTMLElement;
  arrow_left: HTMLElement;
  arrow_right: HTMLElement;
  arrow_scrollInterval: NodeJS.Timeout;
  arrow_pressTimer: NodeJS.Timeout;
  arrow_isLongPress: boolean = false;

  constructor(parent: HTMLElement, group: Group) {
    super();
    this.parent = parent;
    this.group = group;
  }

  create(): HTMLElement {
    const el = this.element = $('.tabs');

    const scrollable = this.scrollable = $('.scrollable');

    this.tabs = new Array<Tab>(this.group.length);
    this.group.map((item, i) => {
      const tab = this.tabs[i] = new Tab(null, item);
      scrollable.appendChild(tab.create());
    });

    this.tabs.map((tab, i) => {
      tab.setTabs(this.tabs);
    });

    // delegate scroll to mouse wheel event for window support (throttling is better?)
    this._register(_addEventListener(scrollable, 'wheel', (e: WheelEvent) => {
      let deltaX: number, deltaY: number;
      if(renderer.process.platform === 'win32') {
        deltaX = e.deltaY;
      } else {
        deltaX = e.deltaX;
      }

      // consume all event n write
      const el = e.currentTarget as HTMLElement;
      const {
        scrollLeft, scrollTop, scrollWidth, scrollHeight,
        clientLeft, clientTop, clientWidth, clientHeight,
      } = el;

      // console.log(`clientWidth: ${clientWidth}, scrollWidth: ${scrollWidth}`);

      let _scrollLeft, MAX_SCROLL_LEFT = scrollWidth - clientWidth;
      if(scrollLeft + deltaX + clientWidth > scrollWidth) {
        _scrollLeft = MAX_SCROLL_LEFT;
      } else if(scrollLeft + deltaX < 0)
        _scrollLeft = 0;
      else
        _scrollLeft = scrollLeft + deltaX;

      this.scrollable.scrollLeft = _scrollLeft;
      // this.slider.style.left = (scrollLeft * clientWidth / scrollWidth).toFixed(2) + 'px';
      this.slider.style.left = Math.ceil(_scrollLeft * clientWidth / scrollWidth) + 'px';

      if(_scrollLeft === 0) {
        this.arrow_left.classList.add('disabled');
        this.arrow_right.classList.remove('disabled');
      } else if(_scrollLeft === MAX_SCROLL_LEFT) {
        this.arrow_left.classList.remove('disabled');
        this.arrow_right.classList.add('disabled');
      } else {
        this.arrow_left.classList.remove('disabled');
        this.arrow_right.classList.remove('disabled');
      }
    }));

    const arrow_left = this.arrow_left = $('.arrow.left.codicon.codicon-triangle-left');
    this._register(_addEventListener(arrow_left, 'mousedown', (e: MouseEvent) => {
      this.arrow_isLongPress = false;

      this.arrow_pressTimer = setTimeout(() => {
        this.arrow_isLongPress = true;
        this.startScrolling('left');
      }, 200);
    }));
    this._register(_addEventListener(arrow_left, 'mouseup', (e: MouseEvent) => {
      clearTimeout(this.arrow_pressTimer);

      if(!this.arrow_isLongPress) {
        this.handleSingleClick('left');
      } else {
        this.stopScrolling();
      }
    }));
    this._register(_addEventListener(arrow_left, 'mouseleave', (e: MouseEvent) => {
      clearTimeout(this.arrow_pressTimer);
      if(this.arrow_isLongPress) {
        this.stopScrolling();
      }
    }));

    const arrow_right = this.arrow_right = $('.arrow.right.codicon.codicon-triangle-right');
    this._register(_addEventListener(arrow_right, 'mousedown', (e: MouseEvent) => {
      this.arrow_isLongPress = false;

      this.arrow_pressTimer = setTimeout(() => {
        this.arrow_isLongPress = true;
        this.startScrolling('right');
      }, 200);
    }));
    this._register(_addEventListener(arrow_right, 'mouseup', (e: MouseEvent) => {
      clearTimeout(this.arrow_pressTimer);

      if(!this.arrow_isLongPress) {
        this.handleSingleClick('right');
      } else {
        this.stopScrolling();
      }
    }));
    this._register(_addEventListener(arrow_right, 'mouseleave', (e: MouseEvent) => {
      clearTimeout(this.arrow_pressTimer);
      if(this.arrow_isLongPress) {
        this.stopScrolling();
      }
    }));

    const scrollbar_h = this.scrollbar_h = $('.scrollbar.horizontal.invisible');
    const slider = this.slider = $('.slider');
    scrollbar_h.appendChild(slider);
    scrollbar_h.style.left = `${16}px`;

    el.appendChild(arrow_left);
    el.appendChild(scrollable);
    el.appendChild(scrollbar_h);
    el.appendChild(arrow_right);

    // this.setScrollVisibility();
    setTimeout(() => this.setScrollVisibility(), 10);
    return el;
  }

  handleSingleClick(direction: string) {
    const wheelEvent = new WheelEvent('wheel', { deltaX: direction === 'left' ? -50 : 50 });
    this.scrollable.dispatchEvent(wheelEvent);
  }

  startScrolling(direction: string) {
    this.stopScrolling();

    this.arrow_scrollInterval = setInterval(() => {
      const wheelEvent = new WheelEvent('wheel', { deltaX: direction === 'left' ? -10 : 10 });
      this.scrollable.dispatchEvent(wheelEvent);
    }, 10);
  }

  stopScrolling() {
    clearInterval(this.arrow_scrollInterval);
  }

  setScrollVisibility() {
    const {
      clientLeft, clientTop, clientWidth, clientHeight,
      scrollLeft, scrollTop, scrollWidth, scrollHeight,
      offsetLeft, offsetTop, offsetWidth, offsetHeight
    } = this.scrollable;

    // console.log('this.scrollable.clientWidth = ', this.scrollable.clientWidth);
    // console.log('this.scrollable.scrollWidth = ', this.scrollable.scrollWidth);

    if(scrollWidth > clientWidth) {
      this.arrow_left.style.display = 'flex';
      this.arrow_right.style.display = 'flex';
      this.scrollbar_h.classList.remove('invisible');
      this.scrollbar_h.classList.add('visible');

      // reload after display arrow
      const {
        clientLeft, clientTop, clientWidth, clientHeight,
        scrollLeft, scrollTop, scrollWidth, scrollHeight,
        offsetLeft, offsetTop, offsetWidth, offsetHeight
      } = this.scrollable;

      console.log(`clientWidth = ${clientWidth}, scrollWidth = ${scrollWidth}`);
      // console.log((clientWidth / scrollWidth * 100).toFixed(2) + '%');
      this.slider.style.width = (clientWidth / scrollWidth * 100).toFixed(2) + '%';

      console.log(`scrollLeft = ${scrollLeft}`);
      this.arrow_left.classList.add('disabled');
      this.arrow_right.classList.remove('disabled');
    } else {
      this.arrow_left.style.display = 'none';
      this.arrow_right.style.display = 'none';
      this.scrollbar_h.classList.remove('visible');
      this.scrollbar_h.classList.add('invisible');
    }
  }

}