import { localize } from '../../common/nls';
import { MappedSashEvent, SplitView, SplitViewItem, SplitViewItemSizeType, SplitViewItemView, VerticalViewItem } from '../component/SplitView';
import { Layout } from '../Layout';
import { ActivitybarPart, ActivitybarPartService } from '../part/ActivitybarPart';
import { SidebarPart, SidebarPartService } from '../part/SidebarPart';
import { SessionPart, SessionPartService } from '../part/SessionPart';
import { Orientation } from '../component/Sash';
import { Parts, MainLayoutService, MainLayout } from './MainLayout';
import { getClientArea } from '../util/dom';
import { activitybarPartServiceId, bodyLayoutServiceId, getService, mainLayoutServiceId, Service, sessionPartServiceId, setService, sidebarPartServiceId, storageServiceId } from '../Service';
import { ActivitybarItem } from '../part/item/ActivitybarItem';
import { SessionsPaneView } from '../paneView/SessionsPaneView';
import { SamplePaneView } from '../paneView/SamplePaneView';
import { TabItem } from '../Types';
import { wrapper } from '../globals';
import { findItemById, findActiveItem } from '../utils';
import { renderer } from '..';
import { StorageService } from '../../common/service/StorageService';

export interface BodyLayoutOptions {}

export interface BodyLayoutService extends Service {
  // getServices(): void;
  inflate(): void;
  recreate(): void;
  layout(offset: number, size: number): void;
  openItem(item: TabItem): void;
  /** 여러 탭을 활성 그룹 뒤에 차례로 붙인다. 첫 번째 탭이 선택되고 포커스를 받는다 */
  openItems(items: TabItem[]): void;
  saveSidebarState(): void;
}

export class BodyLayout extends Layout implements BodyLayoutService, SplitViewItemView {

  get element(): HTMLElement { return this.container; }
  set element(e: HTMLElement) { this.container = e; }

  _size: number = 0;
  get size(): number { return this._size; }
  set size(size: number) { this._size = size; }

  _sizeType: SplitViewItemSizeType = 'wrap_content';
  get sizeType(): SplitViewItemSizeType { return this._sizeType; }
  set sizeType(ty: SplitViewItemSizeType) { this._sizeType = ty; }

  _minimumSize: number = 0;
  get minimumSize(): number { return this._minimumSize; }
  set minimumSize(n: number) { this._minimumSize = n; }

  _maximumSize: number = Number.POSITIVE_INFINITY;
  get maximumSize(): number { return this._maximumSize; }
  set maximumSize(n: number) { this._maximumSize = n; }

  _border: boolean = false;
  get border(): boolean { return this._border; }
  set border(b: boolean) { this._border = b; }

  _sashEnablement: boolean = true;
  get sashEnablement(): boolean { return this._sashEnablement; }
  set sashEnablement(b: boolean) { this._sashEnablement = b; }

  /* layoutContainer(offset: number): void {
    this._splitViewContainer.style.top = `${offset}px`;
    this._splitViewContainer.style.height = `${this._size}px`;
    let dimension = getClientArea(this.mainContainer);
    console.log('dimension =', dimension);
    this.splitView.layout(dimension.width); // Orientation.HORIZONTAL
  } */

  layout(offset: number, size: number): void {
    let dimension = getClientArea(this.container);
    this.splitView.layout(dimension.width);
  }
  onDidChange(mappedEvent: MappedSashEvent): void {}
  snapped(visible: boolean): void {}

  activitybarPart: ActivitybarPart;
  sidebarPart: SidebarPart;
  sessionPart: SessionPart;
  splitView: SplitView<ActivitybarPart | SidebarPart | SessionPart>;

  constructor(parent: HTMLElement, options: BodyLayoutOptions) {
    super(parent);
    this.sizeType = 'fill_parent';
    this.border = true;
    this.sashEnablement = false;
    setService(bodyLayoutServiceId, this);
  }

  create(): void {
    this.container.classList.add(...['body', 'layout']);
    /* for (const { klass, id, role, classes, options } of [
      { klass: SidebarPart, id: Parts.SIDEBAR_PART, role: 'none', classes: ['sidebar', this.getSideBarPosition() === Position.LEFT ? 'left' : 'right'] },
      { klass: SessionPart, id: Parts.SESSION_PART, role: 'main', classes: ['editor'], options: { restorePreviousState: this.willRestoreEditors() } },
    ]) {
      const part = new klass(this.mainContainer, id, role, classes, options);
      this.registerPart(part);
      // this.getPart(id).create(this.mainContainer, options);
      this.getPart(id).create();
    } */

    const activitybarPart = this.activitybarPart = new ActivitybarPart({ id: Parts.ACTIVITYBAR_PART, role: 'none', classes: ['activitybar'], });
    activitybarPart.create();
    const sidebarPart = this.sidebarPart = new SidebarPart({ id: Parts.SIDEBAR_PART, role: 'none', classes: ['sidebar'] });
    sidebarPart.create();
    const sessionPart = this.sessionPart = new SessionPart({ id: Parts.SESSION_PART, role: 'none', classes: ['session']/* , sizeType: 'fill_parent' */ });
    sessionPart.create();

    const splitView = this.splitView = new SplitView(this.container, { orientation: Orientation.HORIZONTAL });
    splitView.addView(activitybarPart);
    splitView.addView(sidebarPart);
    splitView.addView(sessionPart);

    this.parent && this.parent.appendChild(this.container);
  }

  findSidebarIndex(): number {
    return this.splitView.viewItems.findIndex((item) => item.view === this.sidebarPart);
  }

  setSidebarHidden(hidden: boolean): void {
    const index = this.findSidebarIndex();
    if (index < 0)
      return;

    this.splitView.setViewVisible(index, !hidden);
    this.saveSidebarState();
  }

  /**
   * 사이드바의 폭과 표시 여부를 layoutState에 저장한다.
   * 숨겨진 동안 view.size는 0이므로, 폭은 다시 펼칠 때 쓰는 cachedVisibleSize(숨기기 직전 폭)를 저장한다.
   */
  saveSidebarState(): void {
    const index = this.findSidebarIndex();
    if (index < 0)
      return;

    const viewItem = this.splitView.viewItems[index];
    const visible = viewItem.visible;
    const size = visible ? viewItem.view.size : viewItem.cachedVisibleSize;

    renderer.layoutState.sidebar_visible = visible;
    if (size >= this.sidebarPart.minimumSize)
      renderer.layoutState.sidebar_size = size;

    (getService(storageServiceId) as StorageService).set('layoutState', JSON.stringify(renderer.layoutState));
  }

  /* setPartHidden(hidden: boolean, part: Parts): void {
    switch (part) {
      case Parts.SIDEBAR_PART:
        return this.setSidebarHidden(hidden);
    }
  } */

  /* _inflate(): void {

    // const activitybarPartService = getService(activitybarPartServiceId) as ActivitybarPartService;
    // const sidebarPartService = getService(sidebarPartServiceId) as SidebarPartService;

    const items = [
      {
        title: 'Bookmarks',
        id: 'activitybar-item.bookmark',
        panel: new BookmarkPanel(),
        codicon: 'bookmark',
        onClick: (e: any) => {
          // toggle or switch
          const activeItem: ActivitybarItem = this.activitybarPart.getActiveItem();
          if (activeItem) {
            if (activeItem.id === items[0].id) {
              this.activitybarPart.hideActiveItem();
            } else {
              this.activitybarPart.changeActiveItem(items[0].id);
            }
          } else {
            this.activitybarPart.showActiveItem(items[0].id);
          }

          const activePanel = this.sidebarPart.getActivePanel();
          if (activePanel instanceof BookmarkPanel) {
            this.sidebarPart.hideActivePanel();
            this.setPartHidden(true, Parts.SIDEBAR_PART);
          } else {
            this.sidebarPart.hideActivePanel();
            this.sidebarPart.showPanel(items[0].panel);
            this.setPartHidden(false, Parts.SIDEBAR_PART);
          }
          (getService(mainLayoutServiceId) as MainLayout).layout();
        }
      },
      {
        title: 'Sample',
        id: 'activitybar-item.sample',
        panel: new SamplePanel(),
        codicon: 'info',
        onClick: (e: any) => {
          const activeItem: ActivitybarItem = this.activitybarPart.getActiveItem();
          if (activeItem) {
            if (activeItem.id === items[1].id) {
              this.activitybarPart.hideActiveItem();
            } else {
              this.activitybarPart.changeActiveItem(items[1].id);
            }
          } else {
            this.activitybarPart.showActiveItem(items[1].id);
          }

          const activePanel = this.sidebarPart.getActivePanel();
          if (activePanel instanceof SamplePanel) {
            this.sidebarPart.hideActivePanel();
            this.setPartHidden(true, Parts.SIDEBAR_PART);
          } else {
            this.sidebarPart.hideActivePanel();
            this.sidebarPart.showPanel(items[1].panel);
            this.setPartHidden(false, Parts.SIDEBAR_PART);
          }
          (getService(mainLayoutServiceId) as MainLayout).layout();
        }
      },
    ];

    // todo: get active item from disk
    const activeItemIndex = 0;
    const selected = items[activeItemIndex];

    const activitybarPartContainer = this.activitybarPart.container;

    const ul = document.createElement('ul');
    ul.className = 'activitybar-item-container';

    items.forEach((item) => {
      this.activitybarPart.addItem(ul, item);
    });

    activitybarPartContainer.appendChild(ul);
    this.activitybarPart.updateChecked(selected.id, true);

    // const sidebarPartContent = this.sidebarPart.getContentArea();
    const panel = selected.panel;
    this.sidebarPart.showPanel(panel);
  } */

  inflate(): void {
    const items = [
      {
        title: localize('bodyLayout.sessions', 'Manage Sessions'),
        id: 'activitybar-item.sessions',
        paneView: new SessionsPaneView(),
        codicon: 'new-session', // 'bookmark',
        onClick: (e: any) => {
          // console.log('onClick is called ..');

          // toggle or switch

          // activitybar part
          const currActiveItem: ActivitybarItem = this.activitybarPart.getActiveItem();
          const lastActiveItem: ActivitybarItem = this.activitybarPart.lastActiveItem;

          if (currActiveItem) {
            if (currActiveItem.id === items[0].id) {
              this.activitybarPart.hideActiveItem();
            } else {
              this.activitybarPart.changeActiveItem(items[0].id);
            }
          } else {
            this.activitybarPart.showActiveItem(items[0].id);
          }

          // 마지막으로 선택한 아이템을 기억한다. 아래 setSidebarHidden()이 layoutState 전체를 저장한다.
          renderer.layoutState.sidebar_active_id = items[0].id;

          // sidebar part
          const activePaneView = this.sidebarPart.activePaneView;
          if (activePaneView instanceof SessionsPaneView) {
            this.sidebarPart.hideActivePaneView();
            // this.setPartHidden(true, Parts.SIDEBAR_PART);
            this.setSidebarHidden(true);
          } else {
            this.sidebarPart.hideActivePaneView();
            this.sidebarPart.showPaneView(items[0].title, items[0].paneView);
            // this.setPartHidden(false, Parts.SIDEBAR_PART);
            this.setSidebarHidden(false);
          }
          (getService(mainLayoutServiceId) as MainLayout).layout();
        }
      },
      {
        title: 'Sample',
        id: 'activitybar-item.sample',
        paneView: new SamplePaneView(),
        codicon: 'info',
        onClick: (e: any) => {
          // toggle or switch

          // activitybar part
          const currActiveItem: ActivitybarItem = this.activitybarPart.getActiveItem();
          const lastActiveItem: ActivitybarItem = this.activitybarPart.lastActiveItem;

          if (currActiveItem) {
            if (currActiveItem.id === items[1].id) {
              this.activitybarPart.hideActiveItem();
            } else {
              this.activitybarPart.changeActiveItem(items[1].id);
            }
          } else {
            this.activitybarPart.showActiveItem(items[1].id);
          }

          // 마지막으로 선택한 아이템을 기억한다. 아래 setSidebarHidden()이 layoutState 전체를 저장한다.
          renderer.layoutState.sidebar_active_id = items[1].id;

          // sidebar part
          const activePaneView = this.sidebarPart.activePaneView;
          if (activePaneView instanceof SamplePaneView) {
            this.sidebarPart.hideActivePaneView();
            // this.setPartHidden(true, Parts.SIDEBAR_PART);
            this.setSidebarHidden(true);
          } else {
            this.sidebarPart.hideActivePaneView();
            this.sidebarPart.showPaneView(items[1].title, items[1].paneView);
            // this.setPartHidden(false, Parts.SIDEBAR_PART);
            this.setSidebarHidden(false);
          }
          (getService(mainLayoutServiceId) as MainLayout).layout();
        }
      },
    ];

    // 저장된 값이 없거나(이전 버전에서 저장된 상태) 더 이상 없는 아이템이면 첫 번째 아이템을 연다.
    const selected = items.find((item) => item.id === renderer.layoutState.sidebar_active_id) ?? items[0];

    const activitybarPartContainer = this.activitybarPart.container; // getContentArea();

    const ul = document.createElement('ul');
    ul.className = 'activitybar-item-container';

    items.forEach((item) => {
      this.activitybarPart.addItem(ul, item);
    });

    activitybarPartContainer.appendChild(ul);
    this.activitybarPart.updateChecked(selected.id, true);

    this.sidebarPart.showPaneView(selected.title, selected.paneView);

    // 지난번에 사이드바를 숨긴 채 종료했으면 숨긴 상태로 시작한다.
    // 아이콘 클릭으로 숨긴 것과 같은 상태로 맞춰야 다음 클릭 때 기존 토글 로직으로 다시 열린다.
    if (!renderer.layoutState.sidebar_visible) {
      this.activitybarPart.hideActiveItem();
      this.sidebarPart.hideActivePaneView();
      this.setSidebarHidden(true);
    }

    (getService(mainLayoutServiceId) as MainLayout).layout();
  }

  recreate(): void {
    const _old = this.sessionPart;
    const _new = this.sessionPart = new SessionPart({ id: Parts.SESSION_PART, role: 'none', classes: ['session']/* , sizeType: 'fill_parent' */ });
    _new.create();
    this.splitView.replaceView(_old, _new);
  }

  /* activitybarPartService: ActivitybarPartService;
  sidebarPartService: SidebarPartService;

  getServices(): void {
    this.activitybarPartService = getService(activitybarPartServiceId);
    this.sidebarPartService = getService(sidebarPartServiceId);
  } */

  openItem(item: TabItem): void {

    if (['settings', 'shortcuts'].includes(item.kind)) {
      // if exists then focus n return
      const find = findItemById(wrapper.tree, 0, [], item.kind);
      if (find) {
        const { index, pos, group, splitItem, item: findItem } = find;
        const sessionPartService: SessionPartService = getService(sessionPartServiceId);
        sessionPartService.setActiveTab(findItem);
        return;
      }
    }

    this.openItems([item]);
  }

  openItems(items: TabItem[]): void {
    if (items.length === 0) return;

    // 첫 번째 탭만 선택/활성 상태로 두고 나머지는 뒤에 붙기만 한다
    items.forEach((item, i) => {
      item.selected = i === 0;
      item.active = i === 0;
    });

    // find active item position first
    const find_active = findActiveItem(wrapper.tree, 0, []);
    // console.log('find_active =', find_active);

    if (find_active) {
      const { item: activeItem, group: activeGroup } = find_active;

      // turn off active item
      activeItem.selected = false;
      activeItem.active = false;

      // attach backward
      activeGroup.push(...items);
    } else {
      wrapper.tree.list = [ [...items] ];
    }

    // 탭을 여러 개 열어도 다시 그리기는 한 번만 한다
    this.recreate();
    this.layout(0, 0);

    if (items.some(v => v.kind === 'terminal')) {
      // 아직 연결되지 않은 터미널을 모두 만든다 (이미 있는 터미널은 건너뛴다)
      const sessionPartService: SessionPartService = getService(sessionPartServiceId);
      sessionPartService.createTerminal();
    }

    // 세션을 열면 바로 입력(로그인, 비밀번호 등)할 수 있도록 첫 번째 새 터미널로 포커스를 옮긴다.
    const first = items[0];
    if (first.kind === 'terminal')
      first.view?.focus();
  }
}