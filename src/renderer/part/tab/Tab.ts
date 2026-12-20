import { localize } from '../../../common/nls';
import { $, _addEventListener } from '../../util/dom';
// import { ConnStatus, RenderTerminalItem } from '../../../common/Types';
import { ConnStatus, RenderTerminalItem, TabItem } from '../../Types';
import { SessionPartService } from '../SessionPart';
import { bodyLayoutServiceId, getService, sessionPartServiceId } from '../../Service';
import { Disposable } from '../../../common/base/lifecycle';
import { BodyLayoutService } from '../../layout/BodyLayout';
import { wrapper } from '../../globals';
import { cleanSingleSplitItemOnce, collectSelectedItems, findItemById } from '../../utils';
import { isSplitItem, SplitItem } from '../../Types';
import { Term } from '../content/Term';
import { ContextMenuItem } from '../../../common/Types';
import { popup } from '../../util/contextmenu';

export class Tab extends Disposable {

  parent: HTMLElement;
  element: HTMLElement;
  statusDot: HTMLElement;

  // item: RenderTerminalItem;
  item: TabItem;
  // sessionPartService: SessionPartService;
  tabs: Tab[];

  constructor(parent: HTMLElement, item: TabItem) {
    super();
    this.parent = parent;
    this.item = item;
    // this.sessionPartService = getService(sessionPartServiceId);
  }

  setTabs(tabs: Tab[]) { this.tabs = tabs; }

  onMouseDown(e: MouseEvent) {
    (getService(sessionPartServiceId) as SessionPartService).setActiveTab(this.item);
  }

  onDragStart(e: DragEvent): void {
    console.log('onDragStart event is called...');
    // console.log('e =', e);
    e.dataTransfer.setData('text/plain', this.item.uid);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setDragImage(this.element, 0, 0);

    (getService(sessionPartServiceId) as SessionPartService).makeOverlayVisible(true);
  }

  onDragEnter(e: any): void {
    e.preventDefault();
  }

  getTabDragOverLocation(e: DragEvent): 'left' | 'right' {
    const rect = this.element.getBoundingClientRect();
    const offsetXRelativeToParent = e.clientX - rect.left;
    return offsetXRelativeToParent <= rect.width / 2 ? 'left' : 'right';
  }

  computeDropTarget(e: DragEvent): { leftElement: HTMLElement | undefined; rightElement: HTMLElement | undefined } | undefined {
    const isLeftSideOfTab = this.getTabDragOverLocation(e) === 'left';
    const index = this.tabs.findIndex((v: Tab, i: number) => v.item.uid === this.item.uid);
    // const isLastTab = index === this.container.children.length - 1;
    const isLastTab = index === this.tabs.length - 1;
    const isFirstTab = index === 0;

    // Before first tab
    if(isLeftSideOfTab && isFirstTab) {
      return { leftElement: undefined, rightElement: this.element };
    }

    // After last tab
    if(!isLeftSideOfTab && isLastTab) {
      return { leftElement: this.element, rightElement: undefined };
    }

    // Between two tabs
    const tabBefore = isLeftSideOfTab ? this.element.previousElementSibling : this.element;
    const tabAfter = isLeftSideOfTab ? this.element : this.element.nextElementSibling;

    return { leftElement: tabBefore as HTMLElement, rightElement: tabAfter as HTMLElement };
  }

  dropTarget: { leftElement: HTMLElement | undefined; rightElement: HTMLElement | undefined } | undefined;
  updateDropTarget(newTarget: { leftElement: HTMLElement | undefined; rightElement: HTMLElement | undefined } | undefined): void {
    const oldTargets = this.dropTarget;
    if(oldTargets === newTarget || oldTargets && newTarget && oldTargets.leftElement === newTarget.leftElement && oldTargets.rightElement === newTarget.rightElement) {
      return;
    }

    const dropClassLeft = 'drop-target-left';
    const dropClassRight = 'drop-target-right';

    if(oldTargets) {
      oldTargets.leftElement?.classList.remove(dropClassLeft);
      oldTargets.rightElement?.classList.remove(dropClassRight);
    }

    if(newTarget) {
      newTarget.leftElement?.classList.add(dropClassLeft);
      newTarget.rightElement?.classList.add(dropClassRight);
    }

    this.dropTarget = newTarget;
  }

  updateDropFeedback(e: DragEvent, isDND: boolean): void {
    let dropTarget;
    if(isDND) {
      dropTarget = this.computeDropTarget(e);
    } else {
      dropTarget = undefined;
    }
    this.updateDropTarget(dropTarget);
  }

  onDragLeave(e: DragEvent): void {
    this.updateDropFeedback(e, false);
  }

  onDragEnd(e: DragEvent): void {
    console.log('onDragEnd event is called...');
    this.updateDropFeedback(e, false);
    (getService(sessionPartServiceId) as SessionPartService).makeOverlayVisible(false);
  }

  onDragOver(e: DragEvent): void {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    this.updateDropFeedback(e, true);
  }

  onDrop(e: DragEvent): void {
    // console.log('onDrop is called ..');
    e.preventDefault();
    e.stopPropagation();
    const uid = e.dataTransfer.getData('text/plain');
    const isRight = this.getTabDragOverLocation(e) === 'right';

    this.updateDropFeedback(e, false);

    // move tab
    const src = findItemById(wrapper.tree, 0, [], uid);
    const dst = findItemById(wrapper.tree, 0, [], this.item.uid);
    if (!src || !dst || uid === this.item.uid) return;

    let to = dst.pos + (isRight ? 1 : 0);
    // 같은 그룹에서 앞쪽 탭을 뒤로 옮기면 splice로 하나가 빠지므로 보정
    if (src.group === dst.group && src.pos < to) to--;

    src.group.splice(src.pos, 1);
    dst.group.splice(to, 0, src.item);

    // 다른 그룹으로 옮겼다면 selected 정리 + 비어버린 원래 그룹 제거
    if (src.group !== dst.group) {
      dst.group.forEach(t => t.selected = false);
      src.item.selected = true;
      if (src.group.length === 0) {
        src.splitItem.list.splice(src.index[src.index.length - 1], 1);
        // + close 때와 동일한 cleanSingleSplitItemOnce / tree 정리
      } else if (!src.group.some(t => t.selected)) {
        src.group[Math.min(src.pos, src.group.length - 1)].selected = true;
      }
    }

    // recreate + layout (onClick_closeBtn 하단과 동일)
    const bodyLayoutService: BodyLayoutService = getService(bodyLayoutServiceId);
    const sessionPartService: SessionPartService = getService(sessionPartServiceId);
    bodyLayoutService.recreate();
    bodyLayoutService.layout(0, 0); // not use param
    requestAnimationFrame(() => requestAnimationFrame(() => {
      sessionPartService.fit();
    }));
  }

  /** 탭(터미널)을 닫는다. */
  onClick_closeBtn(e: any): void {
    e.stopPropagation();
    closeTab(this.item);
  }

  updateStatus(status: ConnStatus): void {
    if (!this.statusDot) return;
    this.statusDot.className = `tab-status-dot status-${status}`;
    this.statusDot.title = this.connStatusLabel(status);
  }

  create(): HTMLElement {
    // const item = this.item;

    const el = this.element = $('.tab');
    if (this.item.selected) el.classList.add('selected');
    if (this.item.active) el.classList.add('active');

    this._register(_addEventListener(el, 'contextmenu', (e: PointerEvent) => {
      const items: ContextMenuItem[] = [
        {
          label: localize('tab.closeOthers', 'Close Others'),
          enabled: this.tabs.length > 1,
          click: () => closeOtherTabs(this.item)
        },
        {
          label: localize('tab.closeAll', 'Close All'),
          click: () => closeAllTabs(this.item)
        }
      ];
      popup(items);
    }));

    el.draggable = true;
    // el.onmousedown = this.onMouseDown.bind(this);
    // el.ondragstart = this.onDragStart.bind(this);
    // el.ondragenter = this.onDragEnter.bind(this);
    // el.ondragleave = this.onDragLeave.bind(this);
    // el.ondragend = this.onDragEnd.bind(this);
    // el.ondragover = this.onDragOver.bind(this);
    // el.ondrop = this.onDrop.bind(this);

    // this._register(_addEventListener(el, 'mousedown', this.onMouseDown)); // x
    // this._register(_addEventListener(el, 'mousedown', this.onMouseDown.bind(this))); // ?
    // this._register(_addEventListener(el, 'mousedown', () => this.onMouseDown)); // ?
    this._register(_addEventListener(el, 'mousedown', (e) => this.onMouseDown(e))); // o
    this._register(_addEventListener(el, 'dragstart', (e) => this.onDragStart(e)));
    this._register(_addEventListener(el, 'dragenter', (e) => this.onDragEnter(e)));
    this._register(_addEventListener(el, 'dragleave', (e) => this.onDragLeave(e)));
    this._register(_addEventListener(el, 'dragend', (e) => this.onDragEnd(e)));
    this._register(_addEventListener(el, 'dragover', (e) => this.onDragOver(e)));
    this._register(_addEventListener(el, 'drop', (e) => this.onDrop(e)));

    const tabBorderTopContainer = $('.tab-border-top-container');
    el.appendChild(tabBorderTopContainer);

    let typeIcon: HTMLElement;
    if (this.item.kind === 'settings') {
      typeIcon = $(`a.codicon.codicon-settings`);
    } else if (this.item.kind === 'shortcuts') {
      typeIcon = $(`a.codicon.codicon-keyboard`); // record-keys
    } else { // if (this.item.kind === 'terminal') {
      typeIcon = $(`a.codicon.codicon-${this.item.type === 'local' ? 'terminal' : 'globe'}`);
    }
    this._register(_addEventListener(typeIcon, 'click', (e) => this.onClick_closeBtn(e)));
    el.appendChild(typeIcon);

    if (this.item.kind === 'terminal') {
      // status dot (remote only)
      if (this.item.type === 'remote') {
        const dot = this.statusDot = $('span.tab-status-dot');
        dot.className = `tab-status-dot status-${this.item.connStatus ?? 'connecting'}`;
        dot.title = this.connStatusLabel(this.item.connStatus ?? 'connecting');
        el.appendChild(dot);

        // // register status callback on the item
        this.item.onConnStatusChange = (status) => this.updateStatus(status);
      }
    }

    const label = $('.label');
    let title: string;
    if (this.item.kind === 'settings') {
      title = localize('tab.title.settings', 'Settings');
    } else if (this.item.kind === 'shortcuts') {
      title = localize('tab.title.shortcuts', 'Keyboard Shortcuts');
    } else { // if (this.item.kind === 'terminal') {
      title = this.item.title; // '탭입니다';
    }
    label.textContent = title;
    el.appendChild(label);

    /* const tabActionsContainer = $('.tab-actions');
    const actionsContainer = $('.actions-container');
    const closeBtn = $('a.codicon.codicon-close');
    closeBtn.onclick = this.onClick_closeBtn.bind(this);
    actionsContainer.appendChild(closeBtn);
    tabActionsContainer.appendChild(actionsContainer);
    el.appendChild(tabActionsContainer); */

    const tabBorderBottomContainer = $('.tab-border-bottom-container');
    el.appendChild(tabBorderBottomContainer);

    return el;
  }

  getServices(): void {
    // console.log('getServices() is called ...');
    // this.sessionPartService = getService(sessionPartServiceId);
  }

  /** 상태 점(status dot) 툴팁에 보여줄 문구 */
  connStatusLabel(status: ConnStatus): string {
    switch (status) {
      case 'connecting': return localize('tab.status.connecting', 'Connecting');
      case 'connected': return localize('tab.status.connected', 'Connected');
      case 'error': return localize('tab.status.error', 'Error');
      case 'closed': return localize('tab.status.closed', 'Closed');
      default: return status;
    }
  }
}

/**
 * 탭(터미널) 하나를 트리에서 빼고 view를 정리한다.
 * 같은 그룹에 남은 탭이 있으면 오른쪽(없으면 왼쪽) 탭을 돌려주고, 닫힌 탭이 selected였다면 그 탭이 이어받는다.
 * 레이아웃 갱신은 하지 않는다. 여러 탭을 닫을 때 한 번만 하도록 호출한 쪽에서 finishClose()를 부른다.
 */
function removeItem(item: TabItem): TabItem | undefined {
  const find_curr = findItemById(wrapper.tree, 0, [], item.uid);
  if (!find_curr) return undefined;

  const { index, pos, group, splitItem } = find_curr;

  const view = item.view;

  // 터미널 정리: main의 pty/ssh 종료 + renderer 쪽 xterm/리스너 해제
  // (Term.uid는 item.uid와 별개이며, main은 Term.uid로 터미널을 관리한다)
  if (item.kind === 'terminal') {
    window.ipc.send('terminal close', { uid: (view as Term).uid });
  }
  view.dispose();
  view.element.remove();
  item.view = undefined;

  // find this in wrapper n remove
  let next: TabItem | undefined;
  if (group.length > 1) {
    group.splice(pos, 1);
    next = group[Math.min(pos, group.length - 1)];
    if (item.selected) next.selected = true;
  } else {
    splitItem.list.splice(index[index.length - 1], 1);
  }

  if (wrapper.tree.list.length === 1) {
    if (isSplitItem(wrapper.tree.list[0]))
      wrapper.tree = wrapper.tree.list[0] as SplitItem;
  } else
    cleanSingleSplitItemOnce(wrapper.tree);

  return next;
}

/**
 * 탭을 닫은 뒤 마무리: 새 active를 지정하고 SessionPart를 다시 만든다.
 * next가 없으면 active를 넘기지 않는다. (닫힌 탭 중에 active가 없었던 경우)
 */
function finishClose(next: TabItem | undefined): void {
  if (next) {
    next.selected = true;
    next.active = true;
  }

  // body layout recreate
  const bodyLayoutService: BodyLayoutService = getService(bodyLayoutServiceId);
  const sessionPartService: SessionPartService = getService(sessionPartServiceId);
  bodyLayoutService.recreate();
  bodyLayoutService.layout(0, 0); // not use param
  requestAnimationFrame(() => requestAnimationFrame(() => {
    sessionPartService.fit();

    if (next?.kind === 'terminal')
      next.view?.updateStatusbar();
  }));
}

/**
 * 탭(터미널)을 닫는다.
 * 트리에서 항목을 빼고, 빠진 자리의 selected/active를 이웃에게 넘긴 뒤 SessionPart를 다시 만든다.
 */
export function closeTab(item: TabItem): void {
  if (!findItemById(wrapper.tree, 0, [], item.uid)) return;

  let next = removeItem(item);

  // 닫은 탭이 active였다면 새 active를 정한다. 그룹째 사라졌으면 화면에 보이는 첫 아이템(settings/shortcuts 포함)으로 넘긴다.
  if (item.active) {
    if (next == null || next == undefined)
      next = collectSelectedItems(wrapper.tree)[0];
    finishClose(next);
  } else
    finishClose(undefined);
}

/** 같은 그룹에서 item만 남기고 나머지를 닫는다. (탭 우클릭 메뉴, Tab > Close Others) */
export function closeOtherTabs(item: TabItem): void {
  const group = findItemById(wrapper.tree, 0, [], item.uid)?.group;
  if (!group) return;

  const others = group.filter(t => t !== item);
  if (others.length === 0) return;

  const hadActive = others.some(t => t.active);
  others.forEach(t => removeItem(t));

  // 남은 탭은 item 하나뿐이므로 selected를 받고, 닫힌 탭 중에 active가 있었다면 active도 이어받는다.
  item.selected = true;
  finishClose(hadActive ? item : undefined);
}

/** item이 속한 그룹의 탭을 모두 닫는다. (탭 우클릭 메뉴, Tab > Close All) */
export function closeAllTabs(item: TabItem): void {
  const group = findItemById(wrapper.tree, 0, [], item.uid)?.group;
  if (!group) return;

  const targets = [...group];
  const hadActive = targets.some(t => t.active);
  targets.forEach(t => removeItem(t));

  // 그룹째 사라지므로 active였다면 화면에 보이는 첫 아이템(settings/shortcuts 포함)으로 넘긴다.
  finishClose(hadActive ? collectSelectedItems(wrapper.tree)[0] : undefined);
}
