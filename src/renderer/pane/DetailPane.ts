import { localize } from "../../common/nls";
import { ListItemElem, ListItemType } from "../../common/Types";
import { Pane, PaneOptions } from "../Pane";
import { getService, sidebarPartServiceId } from "../Service";
import { SidebarPartService } from "../part/SidebarPart";
import { $ } from "../util/dom";
import * as dom from "../util/dom";
import { _addEventListener } from "../util/dom";
import { renderer } from "..";
import { DisposableStore } from "../../common/base/lifecycle";

/** 상세 표의 한 행. apply 가 있으면 편집 가능하고, 바뀐 값을 반영한 항목 사본을 돌려준다. */
interface DetailValueRow {
  label: string;
  value: string;
  apply?: (value: string) => ListItemElem;
  /** 있으면 input 대신 select 로 그린다 */
  options?: { value: string, label: string }[];
  /** 있으면 확정 전에 검사하고, 통과하지 못하면 원래 값으로 되돌린다 */
  validate?: (value: string) => boolean;
}

/** 로컬에서 원격으로 바꿀 때 url 이 없으면 쓰는 기본값 (새 세션 만들기와 같은 값) */
const DEFAULT_REMOTE_URL: ListItemElem['url'] = { host: '127.0.0.1', port: 22, username: '', password: '' };

export class DetailPane extends Pane {

  // splitView: SplitView<DetailLeft | DetailBody>;

  override layout(offset: number, size: number) {
    // console.log(`layout is called .., offset = ${offset}, size = ${size}`);

    // position sash
    const firstHeader = this.wrap.querySelector('th');
    const width = dom.getTotalWidth(firstHeader);
    const sash = this.wrap.querySelector('.table-sash') as HTMLElement;
    sash.style.left = `${width}px`;
  }

  constructor(parent: HTMLElement, options: PaneOptions) {
    super(parent, options);
    this.element.classList.add('detail');
    this.minimumSize = Pane.HEADER_SIZE;
    this._register({ dispose: () => this.rowStore.dispose() });
  }

  renderHeader(container: HTMLElement): void {
    // const klass: string = this.expanded ? '' : 'collapsed';
    // if (!this.expanded)
    //   this.header.classList.add('collapsed');
    const arrow = $('.arrow');
    const right = $('a.codicon.codicon-chevron-right');
    arrow.appendChild(right);
    this._register(_addEventListener(arrow, 'click', (e: MouseEvent) => {
      this.expanded = !this.expanded;
      (getService(sidebarPartServiceId) as SidebarPartService).layout(null, null);
    }));
    this.header.appendChild(arrow);
    const title = $('h3.title');
    title.textContent = localize('detail.title', 'DETAIL');
    this.header.appendChild(title);
  }

  wrap: HTMLElement;
  /** DETAIL_ROWS 와 같은 순서의 값 셀 */
  valueCells: (HTMLInputElement|HTMLSelectElement)[] | undefined;
  item: ListItemElem | undefined;

  table: HTMLTableElement;
  tbody: HTMLElement;

  /** 상세 값 편집이 확정되면 바뀐 항목 사본을 넘긴다. */
  onChange: ((item: ListItemElem) => Promise<void>) | undefined;
  /** 현재 그려진 행의 이벤트 리스너. setItem 이 다시 불리면 비운다. */
  rowStore = new DisposableStore();

  /**
   * 상세에 표시할 항목을 바꾼다. 선택이 없으면 undefined 를 넘긴다.
   * 폴더/로컬/리모트/선택 없음 상황별로 보여줄 행이 다르다.
   */
  setItem(item: ListItemElem | undefined): void {
    this.item = item;

    this.rowStore.dispose();
    this.rowStore = new DisposableStore();

    const tbody = this.tbody;
    dom.clearNode(tbody);

    if (item) {
      const name = item.title || item.name || '';
      const nameRow: DetailValueRow = {
        label: localize('detail.name', 'Name'),
        value: name,
        apply: (v) => ({ ...item, title: v })
      };

      // 폴더는 종류를 바꿀 수 없고, 세션은 로컬/원격 중에서 고른다
      const typeRow: DetailValueRow = item.type === 'folder'
        ? { label: localize('detail.type', 'Type'), value: localize('detail.folder', 'Folder') }
        : {
          label: localize('detail.type', 'Type'),
          value: item.type,
          options: [
            { value: 'local', label: localize('detail.local', 'Local') },
            { value: 'remote', label: localize('detail.remote', 'Remote') },
          ],
          apply: (v) => ({ ...item, type: v as ListItemType, url: v === 'remote' ? (item.url ?? { ...DEFAULT_REMOTE_URL }) : item.url }),
        };

      if (item.type === 'folder') {
        [
          nameRow,
          typeRow,
          {
            label: localize('detail.subItems', 'SubItems'),
            value: String(item.children?.length ?? 0)
          },
        ].map((row, i) => this.appendRow(tbody, row, i));
      } else if (item.type === 'local') {
        [
          nameRow,
          typeRow,
        ].map((row, i) => this.appendRow(tbody, row, i));
      } else { // if (item.type === 'remote') {
        [
          nameRow,
          typeRow,
          {
            label: localize('detail.host', 'Host'),
            value: item.url?.host || '',
            apply: (v: string) => ({ ...item, url: { ...item.url, host: v } })
          },
          {
            label: localize('detail.port', 'Port'),
            value: item.url?.port != null ? String(item.url.port) : '',
            apply: (v: string) => ({ ...item, url: { ...item.url, port: Number(v) } }),
            validate: (v: string) => /^\d+$/.test(v)
              && 1 <= Number(v) && Number(v) <= 65535
          },
          {
            label: localize('detail.username', 'Username'),
            value: item.url?.username || '',
            apply: (v: string) => ({ ...item, url: { ...item.url, username: v } })
          },
        ].map((row, i) => this.appendRow(tbody, row, i));
      }
    } else {
      [
        { label: localize('detail.subItems', 'SubItems'), value: String(renderer.sessions.length) },
      ].map((row, i) => this.appendRow(tbody, row, i));
    }
  }

  /**
   * 상세 표에 한 행을 추가한다. apply 가 있으면 편집 가능한 input 이 되고,
   * Enter/포커스 이탈 시 확정(onChange), Escape 시 원래 값으로 되돌린다.
   */
  appendRow(tbody: HTMLElement, row: DetailValueRow, i: number): void {
    const tr = $('tr'), th = $('th'), td = $('td');
    const input = (row.options ? $('select') : $('input')) as HTMLInputElement | HTMLSelectElement;
    tr.dataset.parity = i%2 == 0 ? 'even' : 'odd';

    th.textContent = row.label;
    tr.appendChild(th);

    for (const option of row.options ?? []) {
      const el = $('option') as HTMLOptionElement;
      el.value = option.value;
      el.textContent = option.label;
      input.appendChild(el);
    }
    input.value = row.value;

    if (!row.apply) {
      (input as HTMLInputElement).readOnly = true;
    } else if (row.options) {
      // select 는 고르는 즉시 확정
      this.rowStore.add(_addEventListener(input, 'keydown', (e: KeyboardEvent) => e.stopPropagation()));
      this.rowStore.add(_addEventListener(input, 'change', () => {
        if (input.value !== row.value) this.onChange?.(row.apply(input.value));
      }));
    } else {
      const commit = () => {
        if (input.value === row.value) return;
        if (row.validate && !row.validate(input.value)) {
          input.value = row.value;
          return;
        }
        this.onChange?.(row.apply(input.value));
      };
      this.rowStore.add(_addEventListener(input, 'keydown', (e: KeyboardEvent) => {
        e.stopPropagation(); // 목록/전역 키바인딩으로 흘러가지 않게
        if (e.key === 'Enter') {
          e.preventDefault();
          input.blur(); // blur 에서 확정
        } else if (e.key === 'Escape') {
          e.preventDefault();
          input.value = row.value;
          input.blur();
        }
      }));
      this.rowStore.add(_addEventListener(input, 'blur', commit));
    }
    td.appendChild(input);
    tr.appendChild(td);

    tbody.appendChild(tr);
  }

  renderBody(container: HTMLElement): void {
    // draw description in body in here
    /* const p = $('p');
    p.innerHTML = 'blarblarblar<br/>blarblarblar<br/>blarblarblar';
    this.body.appendChild(p); */

    /* const splitView = this.splitView = new SplitView(this.body, { orientation: Orientation.HORIZONTAL });
    const detailLeft = new DetailLeft();
    const detailBody = new DetailBody();
    splitView.addView(detailLeft);
    splitView.addView(detailBody); */

    /*
    <table style="table-layout: fixed; width: 100%; border-collapse: collapse;">
      <tbody>
        <tr><th style="position:relative;">컬럼A<div class="table-sash"></div></th><td>내용A</td></tr>
        <tr><th style="position:relative;">컬럼B<div class="table-sash"></div></th><td>내용B</td></tr>
        <tr><th style="position:relative;">컬럼C<div class="table-sash"></div></th><td>내용C</td></tr>
      </tbody>
    </table>
    */

    const wrap = this.wrap = $('.wrap');
    wrap.style.position = 'relative';

    const table = this.table = $('table') as HTMLTableElement;
    const tbody = this.tbody = $('tbody');

    [
      { label: localize('detail.subItems', 'SubItems'), value: String(renderer.sessions.length) }
    ].map((row, i) => this.appendRow(tbody, row, i));

    table.appendChild(tbody);
    wrap.appendChild(table);
    this.enableTableResizable(wrap);
    this.body.appendChild(wrap);

    // // 렌더 전에 setItem 이 먼저 불렸을 수 있다?
    // this.setItem(this.item);
  }

  enableTableResizable(wrap: HTMLElement) {

    // add sash
    const sash = $('.table-sash');
    wrap.appendChild(sash);

    // add event handler
    this._register(_addEventListener(sash, 'pointerdown', (e: PointerEvent) => {
      e.preventDefault();
      sash.classList.add('active');

      const ths = wrap.querySelectorAll('th');
      // const width = dom.getTotalWidth(firstHeader);

      const startX = e.clientX;
      const startWidth = ths[0].getBoundingClientRect().width;

      // VS Code Sash의 _onPointerMove 구조와 동일
      const onPointerMove = (moveEvent: PointerEvent) => {
        const deltaX = moveEvent.clientX - startX;

        // 마이너스 너비가 되지 않도록 minWidth 제한 (예: 50px)
        const newWidth = Math.max(50, startWidth + deltaX);
        ths.forEach((th) => {
          th.style.width = `${newWidth}px`;
        });

        sash.style.left = `${newWidth - 4/2}px`;
      };

      // VS Code Sash의 _onPointerUp 구조와 동일
      const onPointerUp = () => {
        sash.classList.remove('active');

        // 이벤트 핸들러 제거 (메모리 누수 방지)
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
      };

      // 전역(window)에 이벤트를 걸어야 테이블 밖으로 마우스가 나가도 부드럽게 트래킹됨
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
    }));

    /* const headers = tableEl.querySelectorAll('th');

    headers.forEach((th) => {
      // const sash = th.querySelector('.table-sash');
      // if (!sash) return;

      const sash = $('div.table-sash')
      th.append(sash);

      sash.addEventListener('pointerdown', (e: PointerEvent) => {
        e.preventDefault();
        sash.classList.add('active');

        const startX = e.clientX;
        const startWidth = th.getBoundingClientRect().width;

        // VS Code Sash의 _onPointerMove 구조와 동일
        const onPointerMove = (moveEvent) => {
          const deltaX = moveEvent.clientX - startX;

          // 마이너스 너비가 되지 않도록 minWidth 제한 (예: 50px)
          const newWidth = Math.max(50, startWidth + deltaX);
          th.style.width = `${newWidth}px`;
        };

        // VS Code Sash의 _onPointerUp 구조와 동일
        const onPointerUp = () => {
          sash.classList.remove('active');

          // 이벤트 핸들러 제거 (메모리 누수 방지)
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('pointerup', onPointerUp);
        };

        // 전역(window)에 이벤트를 걸어야 테이블 밖으로 마우스가 나가도 부드럽게 트래킹됨
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
      });
    }); */
  }

}