import { localize } from "../../common/nls";
import { KeyboardInputEvent } from "electron";
import { renderer } from "..";
import { Children, DirentExt, ListItemElem, ContextMenuItem,
  listCutCmdId, listCopyCmdId, listPasteCmdId, listDeleteCmdId } from "../../common/Types";
// import { wrapper } from "../globals";
import { IDisposable, Disposable, DisposableStore } from "../../common/base/lifecycle";
import { $, _addEventListener } from "../util/dom";
import * as dom from "../util/dom";
import { findActiveItem } from "../utils";
import * as utils from "../utils";
import { v4 as uuidv4 } from 'uuid';
import { contextKeyServiceId, contextViewServiceId, getService, keybindingServiceId, mainLayoutServiceId, storageServiceId } from "../Service";
import { ContextViewService } from "../service/ContextViewService";
import { Severity } from "../Types";
import { popup } from "../util/contextmenu";
import { MainLayoutService } from "../layout/MainLayout";
import { StorageService, TreeViewStateType } from "../../common/service/StorageService";
import { FileServiceImpl } from "../service/RenderFileService";
import { ContextKeyService } from "../service/ContextKeyService";
import { listFocusContextKeyName } from "../key/contextKeys";
import { KeybindingService } from "../service/KeybindingService";

const SCROLL_HIDE_TIMEOUT: number = 500;

const fileService = new FileServiceImpl();

/** 마지막으로 포커스를 받은 목록. 키바인딩 커맨드가 어느 목록에 동작할지 정할 때 쓴다 */
let lastFocusedList: List | undefined;

export function getFocusedList(): List | undefined {
  return lastFocusedList;
}

/** 살아 있는 목록 전부. 가져오기처럼 디스크의 세션이 바깥에서 바뀌었을 때 다시 그린다 */
const allLists = new Set<List>();

export async function refreshAllLists(): Promise<void> {
  await Promise.all([...allLists].map(list => list.refresh()));
}

/** 커맨드에 걸린 단축키를 Electron 메뉴 accelerator 로. 메뉴와 실제 키 설정이 항상 같게 한다 */
function acceleratorOf(commandId: string): string {
  return (getService(keybindingServiceId) as KeybindingService).lookupKeybindingAccelerator(commandId) ?? '';
}

export interface ListOptions {}

export class ListDragAndDrop implements IDisposable {

  autoExpandNode: Node | undefined;
  // autoExpandDisposable: IDisposable = Disposable.None;
  // disposables = new DisposableStore();
  timer: NodeJS.Timeout;
  list: List;

  constructor(list: List) {
    this.list = list;
  }

  /** 이 목록에서 끌고 있는 항목들의 디스크 경로. 목록 밖에서 끌어온 것이면 undefined */
  draggedPaths: string[] | undefined;

  /** 끌기 시작한 노드가 선택돼 있으면 선택된 항목 전부, 아니면 그 노드만 끈다. 끄는 노드들을 돌려준다 */
  onDragStart(node: Node): Node[] {
    const nodes = this.list.state.selectedIds.includes(node.shortenedId)
      ? this.list.getSelectedNodes()
      : [node];
    this.draggedPaths = nodes.filter(v => v.data?.path).map(getNodePath);
    return nodes;
  }

  onDragEnd() {
    this.draggedPaths = undefined;
    this.clearAutoExpand();
  }

  onDragEnter() {}
  onDragLeave() {}

  /** 이 목록의 항목을 끌고 있는지 */
  get isDraggingItems(): boolean {
    return !!this.draggedPaths && this.draggedPaths.length > 0;
  }

  onDragOver(targetNode: Node) {
    // let timer;

    const didChangeAutoExpandNode = this.autoExpandNode !== targetNode;
    if (didChangeAutoExpandNode) {
      // this.autoExpandDisposable.dispose();
      if (this.timer) { clearTimeout(this.timer); this.timer = null; };
      this.autoExpandNode = targetNode;
    }

    if (didChangeAutoExpandNode) {
      this.timer = setTimeout(() => {
        if (this.autoExpandNode?.isCollapsed) {
          // do expand
          this.autoExpandNode.setCollapsed(false);
        }
        this.autoExpandNode = undefined;
      }, 500);
    }
  }

  /** 끌던 항목들을 targetNode 폴더로 옮긴다. targetNode 가 없으면 최상위 세션 폴더로 */
  async onDrop(targetNode: Node | undefined): Promise<void> {
    const paths = this.draggedPaths;
    this.onDragEnd();
    if (!paths || paths.length === 0) return;

    const targetDir = targetNode?.data?.path ? getNodePath(targetNode) : renderer.sessionsDir;
    await this.list.moveTo(paths, targetDir);
  }

  clearAutoExpand() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; };
    this.autoExpandNode = undefined;
  }

  dispose() {
    this.clearAutoExpand();
  }
}

export class List extends Disposable {
  container: HTMLElement;
  element: HTMLElement;

  // showList: ListItem[];
  state: {
    selectedIds: string[],
    items: ListItemElem[],
  };

  onClick: (e: MouseEvent, id: string) => void;
  onDblClick: (e: MouseEvent, id: string) => void;
  onSelectionChange: ((items: ListItemElem[]) => void) | undefined;

  // tree: Tree;
  tree: HTMLElement;
  nodes: Node[];

  // scrollable: HTMLElement;
  scrollbar_v: HTMLElement;
  slider: HTMLElement;
  isDragging: boolean;
  mouseIsOver: boolean;
  dnd: ListDragAndDrop;
  /** 키보드 포커스가 있는 노드의 shortenedId */
  focusedId: string | undefined;
  /** 잘라내기/복사한 항목들의 디스크 경로. 목록을 다시 읽으면 id 가 바뀌므로 경로로 기억한다 */
  clipboard: { paths: string[], isCut: boolean } | undefined;
  /** scheduleSync 가 걸어 둔 타이머 */
  syncTimer: ReturnType<typeof setTimeout> | undefined;
  /** 소문자로 바꾼 필터 문자열. 비어 있으면 거르지 않는다 */
  filterText: string = '';
  /** ListPane 의 필터 입력란. 목록 맨 위에서 위 화살표를 누르면 이리로 돌아가고, 새 항목을 만들면 비운다 */
  filterInput: HTMLInputElement | undefined;
  /** 필터 결과가 바뀔 때 호출된다. 걸러서 남은 항목이 하나라도 있는지 넘긴다 */
  onFilterChange: ((hasResults: boolean) => void) | undefined;
  /** 세션을 열 때 호출된다. 트리에 보이는 순서대로 넘긴다 */
  onOpen: ((items: ListItemElem[]) => void) | undefined;

  constructor(container: HTMLElement,
    items: ListItemElem[],
    treeViewState: TreeViewStateType,
    onClick: (e: MouseEvent, id: string) => void,
    onDblClick: (e: MouseEvent, id: string) => void,
    onSelectionChange?: (items: ListItemElem[]) => void
  ) {
    super();
    this.container = container;
    this.state = {
      selectedIds: [],
      items: items || []
    };
    utils.applyTreeViewState(this.state.items, treeViewState?.expanded || []);
    this.onClick = onClick;
    this.onDblClick = onDblClick;
    this.onSelectionChange = onSelectionChange;
    this.dnd = new ListDragAndDrop(this);

    allLists.add(this);
    this._register({ dispose: () => allLists.delete(this) });

    // 세션 폴더가 디스크에서 바뀌면 (앱 밖에서 바꾼 것 포함) 다시 읽는다
    this._register(window.ipc.on('sessions changed', () => this.scheduleSync()));
    this._register({ dispose: () => clearTimeout(this.syncTimer) });
  }

  _onClick(e: MouseEvent, id: string): void {
    // console.log('_onClick is called ..');
    const shortenedId = id.substring(0, 7);
    // const { selectedIds } = this.state;

    // 필터로 숨긴 항목은 shift 범위 선택에 들어가지 않게 한다
    const flattened = utils.flatten(this.nodes).filter(v => !v.isFilteredOut);
    // const find = flattened.find((v) => v.id === id);
    let i: number, find: Node = null, findIdx: number;
    for (i = 0; i < flattened.length; i++) {
      if (flattened[i].shortenedId == shortenedId) {
        find = flattened[i];
        findIdx = i;
        break;
      }
    }

    const cmdOrCtrlKey = renderer.process.platform === 'darwin' ? e.metaKey : e.ctrlKey;
    /* if (cmdOrCtrlKey && e.shiftKey) {
      if (selectedIds.length == 0) return;

    } else */
    if (e.shiftKey) {
      let selectedIds = this.state.selectedIds;
      if (selectedIds.length == 0) return;

      const lastSeletedId = selectedIds[selectedIds.length-1];

      this.state.selectedIds = [];
      selectedIds = this.state.selectedIds;

      let lastIdx: number;
      for (i = 0; i < flattened.length; i++) {
        if (flattened[i].shortenedId == lastSeletedId) {
          // find = flattened[i];
          lastIdx = i;
          break;
        }
      }

      // from ~ to
      let from: number = lastIdx, to: number = findIdx;
      // console.log(`from = ${from}, to =${to}`);

      if (from > to) {
        for (i = from; i >= to; i--) {
          flattened[i].node.classList.add('selected');
          selectedIds.push(flattened[i].shortenedId);
        }
      } else {
        for (i = from; i <= to; i++) {
          flattened[i].node.classList.add('selected');
          selectedIds.push(flattened[i].shortenedId);
        }
      }

      // console.log('...selectedIds =', ...selectedIds);

    } else if (cmdOrCtrlKey) {
      const { selectedIds } = this.state;

      const isSelected = selectedIds.includes(shortenedId);
      const selectedIdx = selectedIds.findIndex((v) => v == shortenedId);

      if (isSelected) {
        find.node.classList.remove('selected');
        selectedIds.splice(selectedIdx, 1);
      } else {
        find.node.classList.add('selected');
        selectedIds.push(shortenedId);
      }
    } else {
      for (i = 0; i < flattened.length; i++) {
        flattened[i].node.classList.remove('selected');
      }

      find.node.classList.add('selected');
      // selectedIds = [ id ];
      this.state = {
        ...this.state,
        selectedIds: [ shortenedId ]
      };
    }

    if (find) {
      this.setFocused(find);
    }

    this.notifySelectionChange();
    this.onClick(e, id);
    // e.stopPropagation();
  }

  /**
   * 현재 선택된 노드의 원본 데이터를 모아 선택 변경을 알린다.
   */
  notifySelectionChange(): void {
    if (!this.onSelectionChange) return;

    const flattened = utils.flatten(this.nodes);
    const items: ListItemElem[] = [];

    const selectedIds = this.state.selectedIds; // Array.from(new Set(this.state.selectedIds));
    for (let i = 0; i < selectedIds.length; i++) {
      const find = flattened.find((node) => node.shortenedId === selectedIds[i]);
      if (find?.data) {
        items.push(find.data);
      }
    }

    this.onSelectionChange(items);
  }

  _onDblClick(e: MouseEvent, id: string): void {
    // console.log('_onDblClick() is called..., id =', id);
    this.onDblClick(e, id);
  }

  _toggleCollapsed(id: string, data: { isCollapsed: boolean }): void {
    // console.log('_onChange() is called..., id =', id);
    this.setScrollVisibility();
    // 필터가 화면에서만 펼친 폴더 안에 있을 수 있으므로 접힌 폴더 안까지 찾는다
    const find = (items: ListItemElem[]): ListItemElem | undefined => {
      for (const item of items) {
        if (item.id === id) return item;
        const found = item.children && find(item.children);
        if (found) return found;
      }
      return undefined;
    };
    const findItem = find(this.state.items);
    if (!findItem) return;
    findItem.isCollapsed = data.isCollapsed;
    this.saveTreeViewState();
  }

  saveTreeViewState(): void {
    const storageService = getService(storageServiceId) as StorageService;
    const val = JSON.stringify({
      // focus: [],
      // selection: [],
      expanded: utils.collectExpandedPaths(this.state.items)
    });
    console.log('val =', val);
    storageService.set('treeViewState', val);
  }

  create(): void {
    const listEl: HTMLElement = this.element = $('.list');
    listEl.classList.add('scrollable');
    // 화살표 네비게이션을 받으려면 목록 자체가 포커스를 가질 수 있어야 한다
    listEl.tabIndex = 0;

    this._register(_addEventListener(listEl, 'keydown', (e: KeyboardEvent) => {
      this._onKeyDown(e);
    }));

    // 목록 하위에서만 보이는 context. 잘라내기/복사/붙여넣기/삭제 키바인딩의 when 에 쓴다
    const contextKeyService: ContextKeyService = getService(contextKeyServiceId);
    const scopedContextKeyService = this._register(contextKeyService.createScoped(listEl));
    const listFocus = scopedContextKeyService.createKey<boolean>(listFocusContextKeyName, false);

    this._register(_addEventListener(listEl, 'focusin', (e: FocusEvent) => {
      lastFocusedList = this;
      // 이름 편집 input 에서는 기본 잘라내기/복사/붙여넣기가 동작해야 한다
      listFocus.set(!(e.target instanceof HTMLInputElement));
    }));
    this._register(_addEventListener(listEl, 'focusout', (e: FocusEvent) => {
      const next = e.relatedTarget as HTMLElement | null;
      if (next && listEl.contains(next)) return; // 목록 내부에서의 포커스 이동은 focusin 에서 처리
      listFocus.set(false);
    }));
    // const scrollable = this.scrollable = $('.scrollable');

    this._register(_addEventListener(listEl, 'wheel', (e: WheelEvent) => {
      let deltaX: number, deltaY: number = e.deltaY;

      // consume all event n write
      const el = e.currentTarget as HTMLElement;
      const {
        scrollLeft, scrollTop, scrollWidth, scrollHeight,
        clientLeft, clientTop, clientWidth, clientHeight,
      } = el;

      let _scrollTop, MAX_SCROLL_TOP = scrollHeight - clientHeight;
      if (scrollTop + deltaY + clientHeight > scrollHeight) {
        _scrollTop = MAX_SCROLL_TOP;
      } else if (scrollTop + deltaY < 0)
        _scrollTop = 0;
      else
        _scrollTop = scrollTop + deltaY;

      this.setScrollTop(_scrollTop);
    }));

    this._register(_addEventListener(listEl, 'mouseover', (e: MouseEvent) => {
      this.mouseIsOver = true;
      this.setScrollVisibility();
    }));
    this._register(_addEventListener(listEl, 'mouseleave', (e: MouseEvent) => {
      this.mouseIsOver = false;
      if (this.scrollbar_v.classList.contains('visible')) {
        this.scrollbar_v.classList.remove('visible');

        const {
          clientLeft, clientTop, clientWidth, clientHeight,
          scrollLeft, scrollTop, scrollWidth, scrollHeight,
          offsetLeft, offsetTop, offsetWidth, offsetHeight
        } = this.element;

        if (scrollHeight > clientHeight) {
          this.scrollbar_v.classList.add('fade');
        }

        this.scrollbar_v.classList.add('invisible');
      }
    }));

    this._register(_addEventListener(listEl, 'click', (e: MouseEvent) => {
      // console.log('click event is called ..');

      // is this right clear selected in here?

      const flattened = utils.flatten(this.nodes);
      for (let i = 0; i < flattened.length; i++) {
        flattened[i].node.classList.remove('selected');
        flattened[i].node.classList.remove('focused');
      }

      this.focusedId = undefined;

      this.state = {
        ...this.state,
        selectedIds: []
      };

      this.notifySelectionChange();
    }));

    // 빈 영역(마지막 blank 줄 포함) 우클릭. 항목 우클릭은 Node 에서 처리하고 여기로 올라오지 않는다
    this._register(_addEventListener(listEl, 'contextmenu', (e: PointerEvent) => {
      // 빈 영역 클릭과 같이 선택을 해제해서 새 항목이 최상위에 만들어지게 한다
      const flattened = utils.flatten(this.nodes);
      for (let i = 0; i < flattened.length; i++) {
        flattened[i].node.classList.remove('selected');
      }

      this.state = {
        ...this.state,
        selectedIds: []
      };

      this.notifySelectionChange();

      const items: ContextMenuItem[] = [
        {
          label: localize('list.newFile', 'New File...'),
          accelerator: '',
          click: () => this.addNode('session')
        },
        {
          label: localize('list.newFolder', 'New Folder...'),
          accelerator: '',
          click: () => this.addNode('folder')
        }
      ];

      // paste: 클립보드에 항목이 있을 때
      if (this.clipboard?.paths.length > 0) {
        items.push(
          { type: 'separator' },
          {
            label: localize('list.paste', 'Paste'),
            accelerator: acceleratorOf(listPasteCmdId),
            click: () => this.paste(renderer.sessionsDir)
          }
        );
      }

      popup(items);
    }));

    // 빈 영역(마지막 blank 줄 포함)에 놓으면 최상위로 옮긴다. 항목 위의 drag 이벤트는 Node 에서 처리하고 여기로 올라오지 않는다
    this._register(_addEventListener(listEl, 'dragover', (e: DragEvent) => {
      if (!this.dnd.isDraggingItems) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      this.dnd.onDragOver(undefined);
    }));
    this._register(_addEventListener(listEl, 'drop', (e: DragEvent) => {
      if (!this.dnd.isDraggingItems) return;
      e.preventDefault();
      this.dnd.onDrop(undefined);
    }));

    const tree = this.tree = $('.tree');
    this.renderNodes();

    const scrollbar_v = this.scrollbar_v = $('.scrollbar.vertical.invisible');
    const slider = this.slider = $('.slider');
    scrollbar_v.appendChild(slider);

    listEl.appendChild(tree);
    this.container.appendChild(listEl);
    // this.container.appendChild(scrollable);
    this.container.appendChild(scrollbar_v);
  }

  /** state.items 로 트리 노드들을 만든다 */
  renderNodes(): void {
    const tree = this.tree;
    this.nodes = [];
    // const list = this.state.showList;
    this.state.items.map((v: ListItemElem, i: number) => {
      const node = new Node(tree, null, this.dnd,
        this._toggleCollapsed.bind(this));
      node.create(v, 0,
        // nodeRender,
        this._onClick.bind(this),
        this._onDblClick.bind(this),
        this.state.selectedIds
      );
      this.nodes.push(node);
    });

    // add blank line at last for clear selection when full
    const node = new Node(tree, null, this.dnd,
      this._toggleCollapsed.bind(this)
    );
    node.createBlank();
    this.nodes.push(node);

    // 다시 그려도 (디스크 변경, 붙여넣기 등) 필터는 유지한다
    this.applyFilter();
  }

  /** 필터를 바꾼다. 이름이나 호스트에 text 가 들어 있는 항목과 그 상위 폴더만 보인다 */
  setFilter(text: string): void {
    const filterText = text.trim().toLowerCase();
    if (filterText === this.filterText) return;
    this.filterText = filterText;
    this.applyFilter();

    // 숨겨진 항목은 선택/포커스에서 뺀다 (안 보이는 항목이 잘라내기/삭제되지 않도록)
    const hidden = new Set(utils.flatten(this.nodes).filter(v => v.isFilteredOut).map(v => v.shortenedId));
    const selectedIds = this.state.selectedIds.filter(id => !hidden.has(id));
    if (selectedIds.length !== this.state.selectedIds.length) {
      this.state = { ...this.state, selectedIds };
      this.notifySelectionChange();
    }
    if (this.focusedId && hidden.has(this.focusedId)) {
      this.focusedId = undefined;
    }

    this.setScrollTop(0);
    this.setScrollVisibility();
  }

  /** 필터를 비운다. 입력란도 같이 비운다 */
  clearFilter(): void {
    if (this.filterInput) this.filterInput.value = '';
    this.setFilter('');
  }

  /**
   * filterText 로 노드들을 숨기거나 보인다. 일치하는 항목이 있는 폴더는 저장된 펼침 상태와 상관없이
   * 화면에서만 펼치고, 필터를 비우면 저장된 상태로 돌아간다.
   */
  applyFilter(): void {
    const query = this.filterText;

    // 반환값: [이 노드들 중 보이는 것이 있는지, 이 노드들(하위 포함) 중 직접 일치한 것이 있는지]
    const walk = (nodes: Node[], ancestorMatched: boolean): [boolean, boolean] => {
      let anyVisible = false, anyMatched = false;
      for (const node of nodes) {
        if (!node.data) continue; // 마지막 blank 줄

        const selfMatched = !!query && matchesFilter(node.data, query);
        // 폴더 이름이 일치하면 그 안의 항목도 모두 보이게 한다 (펼치지는 않는다)
        const [childVisible, childMatched] = walk(node.children, ancestorMatched || selfMatched);
        const visible = !query || ancestorMatched || selfMatched || childVisible;

        node.applyFilter(!visible, selfMatched ? query : '', !!query && childMatched);
        anyVisible ||= visible;
        anyMatched ||= selfMatched || childMatched;
      }
      return [anyVisible, anyMatched];
    };

    const [anyVisible] = walk(this.nodes, false);
    this.onFilterChange?.(!query || anyVisible);
  }

  /**
   * 디스크에서 세션 폴더를 다시 읽어 트리를 새로 그린다. 펼침 상태는 유지하고,
   * selectPaths 에 있는 항목들을 선택한다.
   */
  async refresh(selectPaths: string[] = []): Promise<void> {
    const items: ListItemElem[] = await window.ipc.invoke('read sessions dir');
    const selected = this.replaceItems(items, selectPaths);
    if (selected.length > 0) {
      this.revealNode(selected[selected.length-1]);
    }
  }

  /**
   * 디스크 변경 알림을 받으면 잠시 모았다가 목록을 다시 읽는다.
   * 이름을 편집하는 중이면 입력이 날아가지 않게 편집이 끝날 때까지 미룬다.
   */
  scheduleSync(delay: number = 200): void {
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(async () => {
      this.syncTimer = undefined;
      if (this.isEditing()) {
        this.scheduleSync(500);
        return;
      }
      await this.syncWithDisk();
    }, delay);
  }

  /**
   * 디스크의 세션 폴더와 목록이 다르면 다시 그린다. refresh 와 달리 선택, 포커스, 스크롤 위치를 그대로 둔다.
   * 앱 안의 작업은 스스로 refresh 하므로, 그 뒤에 오는 변경 알림은 내용이 같아 건너뛴다.
   */
  async syncWithDisk(): Promise<void> {
    const items: ListItemElem[] = await window.ipc.invoke('read sessions dir');

    // 읽는 동안 편집을 시작했을 수 있다
    if (this.isEditing()) {
      this.scheduleSync(500);
      return;
    }
    if (sessionsSignature(items) === sessionsSignature(this.state.items)) return;

    const flattened = utils.flatten(this.nodes);
    const selectPaths = this.state.selectedIds
      .map(id => flattened.find(v => v.shortenedId === id))
      .filter(v => v?.data?.path)
      .map(getNodePath);
    const focused = this.getFocusedNode();
    const focusPath = focused?.data?.path ? getNodePath(focused) : undefined;
    const scrollTop = this.element.scrollTop;

    this.replaceItems(items, selectPaths, focusPath);
    this.setScrollTop(Math.min(scrollTop, Math.max(0, this.element.scrollHeight - this.element.clientHeight)));
  }

  /** 이름 편집(새 항목 포함)이나 상세/등록정보 입력란에 입력 중인지 */
  isEditing(): boolean {
    const active = document.activeElement;
    return !!this.tree.querySelector('input.title')
      // 필터 입력란은 목록 내용과 상관없으므로 입력 중에도 다시 읽는다
      || (active instanceof HTMLInputElement && active !== this.filterInput)
      || active instanceof HTMLSelectElement;
  }

  /**
   * items 로 트리를 새로 그린다. 펼침 상태는 유지하고 selectPaths 에 있는 항목들을 선택한다.
   * 포커스는 focusPath 항목, 없으면 마지막 선택 항목에 둔다. 선택된 노드들을 돌려준다.
   */
  private replaceItems(items: ListItemElem[], selectPaths: string[], focusPath?: string): Node[] {
    const expanded = utils.collectExpandedPaths(this.state.items);
    utils.applyTreeViewState(items, expanded);

    // ListPane 의 더블클릭이 renderer.sessions 에서 id 로 항목을 찾으므로 같이 바꾼다
    renderer.sessions = items;

    const disposeAll = (nodes: Node[]) => nodes.forEach(v => {
      disposeAll(v.children);
      v.dispose();
    });
    disposeAll(this.nodes);
    this.tree.replaceChildren();

    this.focusedId = undefined;
    this.state = {
      selectedIds: [],
      items
    };
    this.renderNodes();

    const flattened = utils.flatten(this.nodes).filter(v => v.data?.path);
    const selected = flattened.filter(v => selectPaths.includes(getNodePath(v)));
    for (const node of selected) {
      node.node.classList.add('selected');
      this.state.selectedIds.push(node.shortenedId);
    }
    const focused = (focusPath && flattened.find(v => getNodePath(v) === focusPath)) || selected[selected.length-1];
    if (focused) {
      this.setFocused(focused);
    }

    this.notifySelectionChange();
    this.setScrollVisibility();
    return selected;
  }

  /**
   * 등록정보 팝업/상세 영역에서 바뀐 세션(폴더는 이름만)들을 파일에 저장하고 (이름이 바뀌면 파일 이름도 바꾼다)
   * 목록을 다시 읽어 바뀐 항목들을 선택한다.
   */
  async saveProperties(items: ListItemElem[]): Promise<void> {
    const selectPaths: string[] = [];

    for (const item of items) {
      if (!item.path || !item.name) continue;

      let target = joinPath(item.path, item.name);
      try {
        // 폴더는 저장할 내용이 없고 이름만 바꾼다
        if (item.type !== 'folder') {
          const content: Partial<ListItemElem> = { type: item.type, url: item.url };
          if (item.description != null) content.description = item.description;
          // 비밀번호 암호화는 main 에서 한다
          await window.ipc.invoke('write session file', target, content);
        }

        const newName = item.title;
        if (newName != null && newName !== item.name) {
          const message = validateFileName(newName, []);
          if (message?.severity === Severity.Error) throw new Error(message.content);

          const renamed = joinPath(item.path, newName);
          // 대소문자만 바뀐 경우는 같은 파일이므로 존재 검사에서 뺀다
          if (newName.toLowerCase() !== item.name.toLowerCase() && await fileService.exists(renamed))
            throw new Error(localize('list.alreadyExists', '\'{0}\' already exists', newName));
          await fileService.move(target, renamed);
          target = renamed;
        }
      } catch (error) {
        showError((error as Error).message);
      }
      selectPaths.push(target);
    }

    await this.refresh(selectPaths);
  }

  /** 선택된 노드들. 선택된 폴더 안의 항목은 폴더와 같이 처리되므로 뺀다 */
  getSelectedNodes(): Node[] {
    const selectedIds = this.state.selectedIds;
    const isSelected = (v: Node) => !!v.data?.path && selectedIds.includes(v.shortenedId);
    const hasSelectedParent = (v: Node) => {
      for (let p = v.parent; p; p = p.parent)
        if (isSelected(p)) return true;
      return false;
    };
    return utils.flatten(this.nodes).filter(v => isSelected(v) && !hasSelectedParent(v));
  }

  /** 선택된 세션들. 폴더는 빼고 트리에 보이는 순서대로 돌려준다 */
  getSelectedSessions(): ListItemElem[] {
    const selectedIds = this.state.selectedIds;
    return utils.flatten(this.nodes)
      .filter(v => !v.isDirectory && v.data && selectedIds.includes(v.shortenedId))
      .map(v => v.data);
  }

  /** 선택된 세션을 모두 연다 */
  openSelected(): void {
    const items = this.getSelectedSessions();
    if (items.length > 0) this.onOpen?.(items);
  }

  cutSelected(): void {
    const paths = this.getSelectedNodes().map(getNodePath);
    if (paths.length > 0) this.clipboard = { paths, isCut: true };
  }

  copySelected(): void {
    const paths = this.getSelectedNodes().map(getNodePath);
    if (paths.length > 0) this.clipboard = { paths, isCut: false };
  }

  /** 붙여넣을 폴더 */
  getPasteDir(node: Node | undefined): string {
    // 없으면 최상위
    if (!node) return renderer.sessionsDir;

    // 파일이면 폴더
    if (!node.isDirectory) return node.data.path;

    // 폴더면 풀패쓰
    return getNodePath(node);
  }

  /** 키보드로 붙여넣기. 포커스된 항목(없으면 루트)을 기준으로 한다 */
  async pasteToFocused(): Promise<void> {
    let findFocusedNode = this.getFocusedNode();
    // console.log('findFocusedNode =', findFocusedNode);

    const pasteDir = this.getPasteDir(findFocusedNode);
    // console.log('pasteDir =', pasteDir);

    return this.paste(pasteDir);
  }

  /** 클립보드의 항목들을 targetDir 로 붙여넣는다. 잘라내기면 이동, 복사면 겹치지 않는 이름으로 복사 */
  async paste(targetDir: string): Promise<void> {
    if (!this.clipboard) return;
    const { paths, isCut } = this.clipboard;

    if (isCut) {
      // 잘라낸 항목은 한 번만 붙여넣을 수 있다 (VS Code 와 동일)
      this.clipboard = undefined;
      return this.moveTo(paths, targetDir);
    }

    const pasted: string[] = [];
    try {
      for (const source of paths) {
        const target = await findCopyPath(targetDir, basename(source));
        await fileService.copy(source, target);
        pasted.push(target);
      }
    } catch (error) {
      showError((error as Error).message);
    }

    this.expandDir(targetDir);
    await this.refresh(pasted);
  }

  /**
   * sources 를 targetDir 폴더 안으로 옮기고 옮긴 항목들을 선택한다 (잘라내기 붙여넣기, 끌어다 놓기).
   * 이미 그 폴더에 있는 항목과 자기 자신/하위 폴더로 옮기려는 폴더는 건너뛴다.
   * 같은 이름이 이미 있으면 main 의 move 가 실패하므로 그 항목만 오류로 알리고 나머지는 계속 옮긴다.
   */
  async moveTo(sources: string[], targetDir: string): Promise<void> {
    const moved: string[] = [];
    const errors: string[] = [];

    for (const source of sources) {
      const target = joinPath(targetDir, basename(source));
      if (target === source || isEqualOrParent(targetDir, source)) continue;

      try {
        await fileService.move(source, target);
        moved.push(target);
      } catch (error) {
        errors.push((error as Error).message);
      }
    }

    if (errors.length > 0) showError(errors.join('\n'));
    if (moved.length === 0) return;

    this.expandDir(targetDir);
    await this.refresh(moved);
  }

  /** 선택된 항목들을 확인 후 휴지통으로 보낸다 */
  async deleteSelected(): Promise<void> {
    const nodes = this.getSelectedNodes();
    if (nodes.length === 0) return;

    const message = nodes.length === 1
      ? localize('list.confirmDelete', 'Are you sure you want to delete \'{0}\'?', nodes[0].data.name)
      : localize('list.confirmDeleteMultiple', 'Are you sure you want to delete the following {0} files/directories?', nodes.length);
    const { response } = await window.ipc.invoke('dialog show messagebox', {
      type: 'warning',
      message,
      detail: nodes.length === 1 ? localize('list.restoreFromTrash', 'You can restore from the Trash.') : nodes.map(v => v.data.name).join('\n'),
      buttons: [localize('list.moveToTrash', 'Move to Trash'), localize('common.cancel', 'Cancel')],
      defaultId: 0,
      cancelId: 1
    });
    if (response !== 0) return;

    try {
      for (const node of nodes) {
        await fileService.del(getNodePath(node), { useTrash: true });
      }
    } catch (error) {
      showError((error as Error).message);
    }

    await this.refresh();
  }

  /** dir 폴더 노드를 펼친 상태로 표시해서 다시 그린 뒤에도 안의 항목이 보이게 한다 */
  expandDir(dir: string): void {
    const node = utils.flatten(this.nodes).find(v => v.isDirectory && v.data?.path && getNodePath(v) === dir);
    if (node) node.data.isCollapsed = false;
  }

  scrollHide(): void {
    if (!this.mouseIsOver && !this.isDragging) {
      if (this.scrollbar_v.classList.contains('visible')) {
        this.scrollbar_v.classList.remove('visible');
        this.scrollbar_v.classList.add('invisible');
      }
    }
  }

  scheduleScrollHide(): void {
    if (!this.mouseIsOver && !this.isDragging) {
      let scrollHideTimeout: NodeJS.Timeout;
      if (scrollHideTimeout)
        clearTimeout(scrollHideTimeout);
      scrollHideTimeout = setTimeout(this.scrollHide.bind(this), SCROLL_HIDE_TIMEOUT);
    }
  }

  setScrollVisibility() {
    const {
      clientLeft, clientTop, clientWidth, clientHeight,
      scrollLeft, scrollTop, scrollWidth, scrollHeight,
      offsetLeft, offsetTop, offsetWidth, offsetHeight
    } = this.element;

    if (scrollHeight > clientHeight) {
      this.scrollbar_v.classList.remove('invisible');
      this.scrollbar_v.classList.add('visible');

      setTimeout(() => {
        const {
          clientLeft, clientTop, clientWidth, clientHeight,
          scrollLeft, scrollTop, scrollWidth, scrollHeight,
          offsetLeft, offsetTop, offsetWidth, offsetHeight
        } = this.element;
        // console.log(`clientHeight = ${clientHeight}, scrollHeight = ${scrollHeight}`);
        // console.log((clientHeight / scrollHeight * 100).toFixed(2) + '%');
        this.slider.style.height = (clientHeight / scrollHeight * 100).toFixed(2) + '%';
      }, 10);
    } else {
      this.scrollbar_v.classList.remove('visible');
      this.scrollbar_v.classList.remove('fade');
      this.scrollbar_v.classList.add('invisible');
    }
  }

  /**
   * 스크롤 위치를 옮기면서 커스텀 스크롤바의 슬라이더도 함께 갱신한다.
   */
  setScrollTop(scrollTop: number): void {
    const { clientHeight, scrollHeight } = this.element;
    this.element.scrollTop = scrollTop;
    this.slider.style.top = Math.ceil(scrollTop * clientHeight / scrollHeight) + 'px';
  }

  /**
   * 화면에 보이는(펼쳐진) 노드를 위에서 아래 순서로 돌려준다.
   * 선택 해제용으로 맨 끝에 붙는 빈 줄 노드는 제외한다.
   */
  getVisibleNodes(): Node[] {
    return utils.flatten(this.nodes).filter((node) => !!node.id && !node.isFilteredOut);
  }

  getFocusedNode(): Node | undefined {
    // console.log('this.focusedId =', this.focusedId);
    if (!this.focusedId) return undefined;
    return this.getVisibleNodes().find((node) => node.shortenedId === this.focusedId);
  }

  /**
   * 포커스 표시만 옮긴다. 선택 상태나 스크롤은 건드리지 않는다.
   */
  setFocused(node: Node): void {
    const flattened = utils.flatten(this.nodes);
    for (let i = 0; i < flattened.length; i++) {
      flattened[i].node.classList.remove('focused');
    }

    node.node.classList.add('focused');
    this.focusedId = node.shortenedId;
  }

  /**
   * 포커스와 선택을 함께 옮기고, 필요하면 보이도록 스크롤한다.
   */
  focusNode(node: Node): void {
    const flattened = utils.flatten(this.nodes);
    for (let i = 0; i < flattened.length; i++) {
      flattened[i].node.classList.remove('selected');
      flattened[i].node.classList.remove('focused');
    }

    node.node.classList.add('selected');
    node.node.classList.add('focused');
    this.focusedId = node.shortenedId;
    this.state = {
      ...this.state,
      selectedIds: [ node.shortenedId ]
    };

    this.notifySelectionChange();
    this.revealNode(node);
  }

  /**
   * 노드가 목록 밖으로 잘려 있으면 보이는 위치까지 스크롤한다.
   */
  revealNode(node: Node): void {
    const listEl = this.element;
    const nodeRect = node.node.getBoundingClientRect();
    const listRect = listEl.getBoundingClientRect();

    const top = nodeRect.top - listRect.top + listEl.scrollTop;
    const bottom = top + nodeRect.height;

    if (top < listEl.scrollTop) {
      this.setScrollTop(top);
    } else if (bottom > listEl.scrollTop + listEl.clientHeight) {
      this.setScrollTop(bottom - listEl.clientHeight);
    }
  }

  /**
   * 화살표/Home/End/Enter 로 목록을 이동하고 폴더를 펼치거나 접는다.
   */
  _onKeyDown(e: KeyboardEvent): void {
    // 이름 편집 중이면 입력에 맡긴다
    if (e.target instanceof HTMLInputElement) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    const nodes = this.getVisibleNodes();
    if (nodes.length === 0) return;

    const focused = this.getFocusedNode();
    const index = focused ? nodes.indexOf(focused) : -1;
    let handled = true;

    switch (e.key) {
      case 'ArrowDown':
        this.focusNode(nodes[Math.min(index+1, nodes.length-1)]);
        break;

      case 'ArrowUp':
        // 맨 위에서 한 번 더 누르면 필터 입력란으로 올라간다
        if (index === 0 && this.filterInput) {
          this.filterInput.focus();
          this.filterInput.select();
          break;
        }
        this.focusNode(nodes[Math.max(index-1, 0)]);
        break;

      case 'ArrowRight':
        if (!focused) {
          this.focusNode(nodes[0]);
        } else if (focused.isDirectory && focused.isCollapsed) {
          focused.setCollapsed(false);
        } else if (!focused.isCollapsed && focused.children.length > 0) {
          this.focusNode(focused.children[0]);
        }
        break;

      case 'ArrowLeft':
        if (!focused) {
          this.focusNode(nodes[0]);
        } else if (focused.isDirectory && !focused.isCollapsed) {
          focused.setCollapsed(true);
        } else if (focused.parent) {
          this.focusNode(focused.parent);
        }
        break;

      case 'Home':
        this.focusNode(nodes[0]);
        break;

      case 'End':
        this.focusNode(nodes[nodes.length-1]);
        break;

      case 'F2':
        if (focused)
          focused.rename();
        break;

      case 'Enter':
        if (!focused) break;
        // 폴더 하나만 선택했으면 펼치거나 접고, 그 밖에는 선택된 세션을 모두 연다 (폴더는 건너뛴다)
        if (focused.isDirectory && new Set(this.state.selectedIds).size <= 1) {
          focused.setCollapsed(!focused.isCollapsed);
        } else {
          this.openSelected();
        }
        break;

      default:
        handled = false;
    }

    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  addNode(type: string) {
    // 새 항목이 필터에 걸려 바로 숨겨지지 않도록 필터를 비운다
    if (this.filterText) this.clearFilter();

    // add node in first folder start with selected or not

    const { selectedIds } = this.state;
    // const anySelected = selectedIds.length > 0;
    const flattened = utils.flatten(this.nodes);
    let targetNode: Node = null;

    let depth = 0;

    if (selectedIds.length > 0) {
      // find first folder from last selected?
      const findId = selectedIds[selectedIds.length-1];
      const findNode = flattened.find((v) => v.shortenedId === findId);

      if (findNode) {
        // targetNode is always folder
        if (findNode.type == 'folder') {
          targetNode = findNode;

          // find depth when folder
          let node = targetNode.parent;
          depth++;

          for (; node != null;) {
            node = node.parent;
            depth++;
          }
        } else {
          targetNode = findNode.parent;

          // find depth when file
          let node = targetNode;

          for (; node != null;) {
            node = node.parent;
            depth++;
          }
        }
      }

      console.log('depth =', depth);
    }

    const data: ListItemElem = {
      type: type === 'folder' ? 'folder' : 'remote',
      id: uuidv4()
    };

    const containerDom = targetNode == null ? this.tree : targetNode.wrapper;
    const node: Node = new Node(containerDom, targetNode, this.dnd, this._toggleCollapsed.bind(this));
    const nodeList: Node[] = targetNode == null ? this.nodes : targetNode.children;

    let isCreating = false;

    if (targetNode != null) {
      targetNode.wrapper.classList.remove('collapsed');
    }

    node.createEdit(data, depth,
      ///*
      () => { // onCancel
        node.dispose();

        // delete dom
        if (targetNode == null) {
          // remove from this.tree
          this.tree.removeChild(node.wrapper);
        } else {
          // remove from targetNode.wrapper
          targetNode.wrapper.removeChild(node.wrapper);
        }

        (getService(contextViewServiceId) as ContextViewService).hide();
      },
      async () => { // onFinish
        if (isCreating) return;

        const name = node.input.value;
        const siblingNames = node.getSiblings().map(v => v.titleEl.textContent);
        const message = validateFileName(name, siblingNames);
        if (message?.severity === Severity.Error) {
          showInputMessage(node.input, message);
          return;
        }

        // 새 항목은 targetNode 폴더 안, 없으면 최상위 세션 폴더에 만든다
        const dir = targetNode == null ? renderer.sessionsDir : getNodePath(targetNode);
        const target = joinPath(dir, name);

        isCreating = true;

        try {
          // writeFileAtomic 은 기존 파일을 덮어쓰므로 목록에 안 보이는 파일(.DS_Store 등)까지 한 번 더 확인한다
          if (await fileService.exists(target)) throw new Error(localize('list.alreadyExists', '\'{0}\' already exists', name));

          if (type == 'folder')
            await fileService.createFolder(target);
          else
            await fileService.writeFileAtomic(target, JSON.stringify({ type: 'remote', url: { host: '127.0.0.1', port: 22, username: '', password: '' } }, null, 2));
        } catch (error) {
          isCreating = false;
          showInputMessage(node.input, { content: (error as Error).message, severity: Severity.Error });
          node.input.focus();
          return;
        }

        showInputMessage(node.input, null);
        node.dispose();
        node.wrapper.remove();

        this.expandDir(dir);
        await this.refresh([target]);
        this.element.focus();
      }
      //*/
    );

    this.setScrollVisibility();

    // scrollTo if necessary
    // this.revealNode(node);
  }

  collapseAll() {

    // UI
    const nodes = utils.flatten(this.nodes);
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].isDirectory && !nodes[i].isCollapsed) {
        nodes[i].isCollapsed = true;
        nodes[i].wrapper.classList.add('collapsed');
      }
    }

    // data
    const items = utils.flatten(this.state.items);
    for (let i = 0; i < items.length; i++) {
      if (items[i].isDirectory && !items[i].isCollapsed) {
        items[i].isCollapsed = true;
        // nodes[i].wrapper.classList.add('collapsed');
      }
    }
    this.saveTreeViewState();

    // await this.refresh();
    this.setScrollVisibility();
  }

}

type InputMessage = { content: string; severity: Severity };

/** VS Code 의 validateFileName 과 같은 규칙으로 새 이름을 검사한다 */
function validateFileName(name: string, siblingNames: string[]): InputMessage | null {

  // Name not provided
  if (!name || name.length === 0 || /^\s+$/.test(name)) {
    return {
      content: localize('list.emptyName', 'Name must be provided.'),
      severity: Severity.Error
    };
  }

  if (/[\\/]/.test(name)) {
    return {
      content: localize('list.invalidChar', 'A file or folder name cannot contain \'/\' or \'\\\'.'),
      severity: Severity.Error
    };
  }

  // Do not allow to overwrite existing
  // (macOS/Windows 는 대소문자를 구분하지 않으므로 대소문자 무시하고 비교)
  if (siblingNames.some(v => v.toLowerCase() === name.toLowerCase())) {
    return {
      content: localize('list.nameExists', '{0} already exists at this location. Please choose a different name.', name),
      severity: Severity.Error
    };
  }

  // const names = coalesce(name.split(/[\\/]/));
  // if (names.some(name => /^\s|\s$/.test(name))) {
  if (/^\s|\s$/.test(name)) {
    return {
      content: localize('list.nameWhitespace', 'Leading or trailing whitespace detected in name.'),
      severity: Severity.Warning
    };
  }

  return null;
}

/** input 아래에 ContextView 로 검증 메시지를 표시한다. message 가 null 이면 숨긴다 */
function showInputMessage(input: HTMLInputElement, message: InputMessage | null): void {
  input.classList.remove('idle');
  input.classList.remove('info');
  input.classList.remove('warning');
  input.classList.remove('error');

  if (!message) {
    input.classList.add('idle');

    (getService(contextViewServiceId) as ContextViewService).hide();
    return;
  }

  function classFor(severity: Severity): string {
    switch (severity) {
      case Severity.Info: return 'info';
      case Severity.Warning: return 'warning';
      default: return 'error';
    }
  }

  // 색은 css(index.css)에서 클래스별로 지정한다
  input.classList.add(classFor(message.severity));

  let div: HTMLElement;

  const layout = () => {
    const totalWidth = dom.getTotalWidth(input);
    return div.style.width = totalWidth + 'px';
  };

  (getService(contextViewServiceId) as ContextViewService).show({
    getAnchor: () => input,
    render: (container: HTMLElement) => {
      div = dom.append(container, $('.input-msgbox'));
      layout();

      const spanElement = document.createElement('span');
      spanElement.textContent = message.content;
      spanElement.classList.add(classFor(message.severity));

      dom.append(div, spanElement);
    },
    onHide: null
  });
}

/** main 에서 받은 경로의 구분자(/ 또는 \\)를 유지하며 이어붙인다 */
function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

function basename(path: string): string {
  return path.substring(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/** path 가 parent 와 같거나 parent 폴더 안에 있는지 */
function isEqualOrParent(path: string, parent: string): boolean {
  // joinPath(parent, '') 는 끝에 구분자가 붙은 parent 다
  return path === parent || path.startsWith(joinPath(parent, ''));
}

/** 노드가 가리키는 파일/폴더의 전체 경로 (data.path 는 상위 폴더 경로다) */
function getNodePath(node: Node): string {
  return joinPath(node.data.path, node.data.name);
}

/** 목록에 보이는 내용이 같은지 비교하기 위한 문자열. 매번 바뀌는 id, 펼침 상태, mtime/size 와 순서는 무시한다 */
const signatureIgnoredKeys = new Set(['id', 'isCollapsed', 'mtime', 'size', 'children']);

function sessionsSignature(items: ListItemElem[]): string {
  const entries: string[] = [];
  const walk = (list: ListItemElem[]): void => {
    for (const item of list) {
      entries.push(JSON.stringify(item, (key, value) => signatureIgnoredKeys.has(key) ? undefined : value));
      if (item.children) walk(item.children);
    }
  };
  walk(items);
  return entries.sort().join('\n');
}

/** VS Code 와 같이 'a.txt' -> 'a copy.txt' -> 'a copy 2.txt' 순으로 비어 있는 이름을 찾는다 */
async function findCopyPath(dir: string, name: string): Promise<string> {
  let target = joinPath(dir, name);
  if (!await fileService.exists(target)) return target;

  const lastDot = name.lastIndexOf('.');
  const stem = lastDot > 0 ? name.substring(0, lastDot) : name;
  const ext = lastDot > 0 ? name.substring(lastDot) : '';

  for (let i = 1; ; i++) {
    target = joinPath(dir, `${stem} copy${i > 1 ? ' ' + i : ''}${ext}`);
    if (!await fileService.exists(target)) return target;
  }
}

/** 이름이나 (원격 세션의) 호스트에 query(소문자) 가 들어 있는지 */
function matchesFilter(data: ListItemElem, query: string): boolean {
  return (data.title ?? '').toLowerCase().includes(query)
    || (data.url?.host ?? '').toLowerCase().includes(query);
}

function showError(message: string): void {
  window.ipc.invoke('dialog show messagebox', { type: 'error', message });
}

export class Node extends Disposable implements Children<Node> {
  container: HTMLElement;
  wrapper: HTMLElement;
  node: HTMLElement;
  input: HTMLInputElement;
  titleEl: HTMLElement;

  parent: Node;
  children: Node[] = [];
  isCollapsed: boolean = false;
  isRenaming: boolean = false;
  /** 필터에 걸려 숨겨졌는지 */
  isFilteredOut: boolean = false;
  /** 필터 때문에 화면에서만 펼쳤는지. 저장된 펼침 상태(data.isCollapsed)는 그대로다 */
  isFilterExpanded: boolean = false;

  id: string;
  shortenedId: string;
  type: string;
  isDirectory: boolean = false;
  data: ListItemElem | undefined;

  targetNode: Node | undefined;
  dnd: ListDragAndDrop;
  toggleCollapsed: (id: string, data: { isCollapsed: boolean }) => void;

  constructor(container: HTMLElement, parent: Node,
    dnd: ListDragAndDrop,
    toggleCollapsed: (id: string, data: { isCollapsed: boolean }) => void
  ) {
    super();
    this.container = container;
    this.parent = parent;
    this.dnd = dnd;
    this.toggleCollapsed = toggleCollapsed;
  }

  create(
    data: ListItemElem,
    level: number = 0,
    // nodeRender: (data: ListItemElem) => HTMLElement | null,
    onClick: (e: MouseEvent, id: string) => void,
    onDblClick: (e: MouseEvent, id: string) => void,
    selectedIds: string[]
  ): void {
    this.id = data.id;
    this.shortenedId = data.id.substring(0, 7);
    this.type = data.type;
    this.isDirectory = data.isDirectory === true;
    this.data = data;

    const isSelected = selectedIds.includes(data.id);
    const hasChildren = Array.isArray(data.children) && data.children.length > 0;
    const isCollapsed = this.isCollapsed = data.isCollapsed == null || data.isCollapsed == undefined
      ? true : data.isCollapsed;

    const wrapper = this.wrapper = $('.wrapper');
    const node = this.node = $('.node');

    node.style.paddingLeft = `${4+level*16}px`;

    if (
      // data.type !== 'folder' &&
      level !== 0
    ) {
      for (let i = 0; i < level; i++) {
        const indent = $('.indent');
        // 마지막에만 8이고 그전은 16으로
        indent.style.left = `${4+i*16+8}px`;
        const guide = $('.guide');
        indent.appendChild(guide);
        node.appendChild(indent);
      }
    }

    this._register(_addEventListener(node, 'click', (e: MouseEvent) => {
      onClick(e, data.id);
      e.stopPropagation();
    }));
    this._register(_addEventListener(node, 'dblclick', (e: MouseEvent) => {
      onDblClick(e, data.id);
    }));

    this._register(_addEventListener(node, 'mousedown', (e: MouseEvent) => {
      // console.log('mousedown event is called...');
      // onClick(e, data.id);
      // e.stopPropagation();
    }));

    node.draggable = true;
    this._register(_addEventListener(node, 'dragstart', (e: DragEvent) => {
      console.log('dragstart event is called...');

      const uri = data.title;
      console.log('uri =', uri);
      let label: string | undefined = uri;

      e.dataTransfer.setData('text/plain', uri);
      e.dataTransfer.effectAllowed = 'copyMove';

      const elements = this.dnd.onDragStart(this);

      if (e.dataTransfer.setDragImage) {
        const dragImage = $('.drag-image');

        if (elements.length > 1)
          label = String(elements.length);
        else
          label = uri;
        dragImage.textContent = label;

        const getDragImageContainer = (e: HTMLElement | null) => {
          while (e && !(e.classList.contains('layout') && e.classList.contains('main'))) {
            e = e.parentElement;
          }
          return e || node.ownerDocument;
        };

        const container = getDragImageContainer(node);
        // console.log('container =', container);
        container.appendChild(dragImage);
        e.dataTransfer.setDragImage(dragImage, -10, -10);
        setTimeout(() => container.removeChild(dragImage), 0);
      }

      node.classList.add('dragging');

    }));
    this._register(_addEventListener(node, 'dragend', (e: DragEvent) => {
      console.log('dragend event is called...');
      node.classList.remove('dragging');
      // 목록 밖에 놓거나 취소한 경우에도 끌던 상태를 지운다
      this.dnd.onDragEnd();
    }));
    this._register(_addEventListener(node, 'dragenter', (e: DragEvent) => {
      console.log('dragenter event is called...');
    }));
    this._register(_addEventListener(node, 'dragleave', (e: DragEvent) => {
      console.log('dragleave event is called...');

      if (this.targetNode) {
        this.targetNode.wrapper.classList.remove('drop-target');
        this.targetNode = undefined;
      }
    }));
    this._register(_addEventListener(node, 'dragover', (e: DragEvent) => {
      console.log('dragover event is called...');
      // 목록 빈 영역의 dragover 로 올라가지 않게 한다
      e.stopPropagation();

      // 이 목록의 항목을 끌 때만 놓을 수 있다
      if (!this.dnd.isDraggingItems) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';

      // find target node (first folder node, null if not exist)
      let findNode: Node = this, targetNode: Node = null;

      for (;findNode !== null && findNode.type !== 'folder';) {
        findNode = findNode.parent;
      }

      if (findNode) {
        this.targetNode = targetNode = findNode;
        this.targetNode.wrapper.classList.add('drop-target');
      } else if (this.targetNode) {
        this.targetNode.wrapper.classList.remove('drop-target');
        this.targetNode = undefined;
      }

      this.dnd.onDragOver(targetNode);
    }));

    this._register(_addEventListener(node, 'drop', (e: DragEvent) => {
      console.log('drop event is called...');
      // 목록 빈 영역의 drop 으로 올라가 두 번 옮기지 않게 한다
      e.stopPropagation();
      if (!this.dnd.isDraggingItems) return;
      e.preventDefault();

      node.classList.remove('dragging');

      // 폴더 조상이 없는 최상위 항목 위에 놓으면 targetNode 가 없어 최상위로 옮긴다
      const targetNode = this.targetNode;
      if (this.targetNode) {
        this.targetNode.wrapper.classList.remove('drop-target');
        this.targetNode = undefined;
      }

      this.dnd.onDrop(targetNode);
    }));

    const content = $('.content');

    // const onProperties = () => {
    //   (getService(mainLayoutServiceId) as MainLayoutService).showPopup('properties', data);
    // }; // this.properties();

    this._register(_addEventListener(content, 'contextmenu', (e: PointerEvent) => {
      // 목록 빈 영역 메뉴가 같이 뜨지 않도록 한다
      e.stopPropagation();

      // 이름 편집 중에는 input 의 기본 메뉴를 쓴다
      if (this.isRenaming) return;

      // 상황별 메뉴 생성
      const list = this.dnd.list;

      // VS Code 처럼 선택되지 않은 항목을 우클릭하면 그 항목만 선택한다
      if (!list.state.selectedIds.includes(this.shortenedId))
        list.focusNode(this);

      const selectedIds = Array.from(new Set(list.state.selectedIds));
      const isSingle = selectedIds.length === 1;
      const isDirectory = this.isDirectory;

      const groups: ContextMenuItem[][] = [];

      // open: 선택에 세션이 있을 때. 여러 개면 각각 새 탭으로 연다
      if (list.getSelectedSessions().length > 0) {
        groups.push([
          {
            label: localize('list.open', 'Open'),
            accelerator: 'Enter',
            click: () => list.openSelected()
          }
        ]);
      }

      // new file n folder: 디렉토리일때
      if (isDirectory) {
        groups.push([
          {
            label: localize('list.newFile', 'New File...'),
            accelerator: '',
            click: () => list.addNode('session')
          },
          {
            label: localize('list.newFolder', 'New Folder...'),
            accelerator: '',
            click: () => list.addNode('folder')
          }
        ]);
      }

      // cut, copy: 항상, paste: 클립보드에 항목이 있을 때
      const clipboardGroup: ContextMenuItem[] = [];

      clipboardGroup.push(
        {
          label: localize('list.cut', 'Cut'),
          accelerator: acceleratorOf(listCutCmdId),
          click: () => list.cutSelected()
        },
        {
          label: localize('list.copy', 'Copy'),
          accelerator: acceleratorOf(listCopyCmdId),
          click: () => list.copySelected()
        }
      );

      if (list.clipboard?.paths.length > 0 && isDirectory) {
        clipboardGroup.push({
          label: localize('list.paste', 'Paste'),
          accelerator: acceleratorOf(listPasteCmdId),
          click: () => list.paste(list.getPasteDir(this))
        });
      }
      groups.push(clipboardGroup);

      // rename, delete: 항상
      const editGroup: ContextMenuItem[] = [];

      editGroup.push({
        label: localize('list.rename', 'Rename'),
        accelerator: 'F2',
        click: () => this.rename()
      });
      editGroup.push({
        label: localize('list.delete', 'Delete'),
        accelerator: acceleratorOf(listDeleteCmdId),
        click: () => list.deleteSelected()
      });

      groups.push(editGroup);

      groups.push([
        {
          label: localize('list.properties', 'Properties'),
          accelerator: 'P',
          click: () => {

            const flattened = utils.flatten(this.dnd.list.nodes);
            const selectedIds = this.dnd.list.state.selectedIds;
            // const items = this.dnd.list.state.items;
            const items: ListItemElem[] = [];

            for (let i = 0; i < selectedIds.length; i++) {
              const find = flattened.find((node) => node.shortenedId === selectedIds[i]);
              if (find && find.data) {
                items.push(find.data);
              }
            }

            (getService(mainLayoutServiceId) as MainLayoutService).showPopup('properties', items,
              (updated: ListItemElem[]) => this.dnd.list.saveProperties(updated));
          }
        }
      ]);

      // 비어 있는 그룹은 빼고 그룹 사이에만 separator 를 넣는다
      const items: ContextMenuItem[] = [];
      for (const group of groups.filter(v => v.length > 0)) {
        if (items.length > 0) items.push({ type: 'separator' });
        items.push(...group);
      }
      popup(items);
    }));

    const header = $('.ln-header');
    if (data.isDirectory) {
      const arrow = $('.arrow');
      if (isCollapsed) wrapper.classList.add('collapsed');
      this._register(_addEventListener(arrow, 'click', (e: MouseEvent) => {
        const isCollapsed = wrapper.classList.contains('collapsed');
        const toggled = !isCollapsed;
        this.setCollapsed(toggled);
        e.stopPropagation();
      }));

      const collapseArrow = $('a.codicon.codicon-chevron-right');
      if (collapseArrow)
        arrow.appendChild(collapseArrow);
      else
        arrow.innerHTML = '>';

      header.appendChild(arrow);
    }
    content.appendChild(header);

    const body = $('.ln-body');
    // const listItem = nodeRender ? nodeRender(data) : data.title || `node#${data.id}`;
    // body.append(listItem);

    const listItem = $('.list-item');
    const span = $('span.icon');
    const codicon = data.type === 'folder' ? 'folder' :
      data.type === 'local' ? 'terminal' /* 'package' */ :
      data.type === 'remote' ? 'globe' : data.type;
    if (data.type !== 'folder') {
      const itemIcon = $(`a.codicon.codicon-${codicon}`);
      span.appendChild(itemIcon);
    }
    listItem.appendChild(span);

    const titleEl = this.titleEl = $('span.title');
    titleEl.textContent = data.title;
    listItem.appendChild(titleEl);

    body.appendChild(listItem);
    content.appendChild(body);

    node.appendChild(content);
    wrapper.appendChild(node);

    if (hasChildren) {
      // this.children = [];
      data.children.map((v: ListItemElem, i: number) => {
        const _node = new Node(wrapper, this, this.dnd, this.toggleCollapsed);
        _node.create(v, level+1, /* nodeRender, */onClick, onDblClick, selectedIds);
        this.children.push(_node);
      });
    }

    this.container.appendChild(wrapper);
  }

  setCollapsed(isCollapsed: boolean) {
    this.isCollapsed = isCollapsed;
    if (isCollapsed)
      this.wrapper.classList.add('collapsed');
    else
      this.wrapper.classList.remove('collapsed');

    this.isFilterExpanded = false;
    this.toggleCollapsed(this.id, { isCollapsed: isCollapsed });
  }

  /**
   * 필터 결과를 반영한다. hidden 이면 숨기고, highlight 가 있으면 제목에서 그 부분을 강조하고,
   * expand 면 화면에서만 펼친다. expand 가 아니면 필터로 펼쳤던 폴더를 저장된 상태로 되돌린다.
   */
  applyFilter(hidden: boolean, highlight: string, expand: boolean): void {
    this.isFilteredOut = hidden;
    this.wrapper.classList.toggle('filtered-out', hidden);

    // 이름 편집 중인 제목은 건드리지 않는다 (textContent 를 이전 이름으로 쓴다)
    if (this.titleEl && !this.isRenaming) {
      const title = this.titleEl.textContent ?? '';
      const at = highlight ? title.toLowerCase().indexOf(highlight) : -1;
      if (at < 0) {
        this.titleEl.textContent = title;
      } else {
        const mark = document.createElement('mark');
        mark.textContent = title.substring(at, at + highlight.length);
        this.titleEl.replaceChildren(title.substring(0, at), mark, title.substring(at + highlight.length));
      }
    }

    if (!this.isDirectory) return;

    if (expand && this.isCollapsed) {
      this.isCollapsed = false;
      this.isFilterExpanded = true;
      this.wrapper.classList.remove('collapsed');
    } else if (!expand && this.isFilterExpanded) {
      this.isCollapsed = this.data?.isCollapsed ?? true;
      this.isFilterExpanded = false;
      this.wrapper.classList.toggle('collapsed', this.isCollapsed);
    }
  }

  /** 같은 폴더에 있는 다른 노드들 (마지막 blank 노드 제외) */
  getSiblings(): Node[] {
    const siblings = this.parent ? this.parent.children : this.dnd.list.nodes;
    return siblings.filter(v => v !== this && v.titleEl);
  }

  /**
   * 제목 자리에 input 을 띄워 이름을 편집하고, 확정하면 디스크의 파일/폴더 이름을 바꾼다.
   * VS Code 탐색기와 같이 Enter 는 확정, Escape 는 취소, 포커스를 잃으면 확정(오류면 취소)한다.
   */
  rename(): void {
    if (this.isRenaming || !this.titleEl || !this.data?.path) return;
    this.isRenaming = true;

    const titleEl = this.titleEl;
    const oldName = titleEl.textContent;
    const siblingNames = this.getSiblings().map(v => v.titleEl.textContent);
    const store = new DisposableStore();
    let isCommitting = false;

    const input = $('input.title') as HTMLInputElement;
    input.value = oldName;
    titleEl.style.display = 'none';
    titleEl.after(input);

    // 편집 중에는 드래그, 노드 클릭(선택)/더블클릭(열기)이 일어나지 않도록 한다
    this.node.draggable = false;
    for (const type of ['click', 'dblclick', 'mousedown']) {
      store.add(_addEventListener(input, type, (e: MouseEvent) => e.stopPropagation()));
    }

    const finish = () => {
      store.dispose();
      showInputMessage(input, null);
      input.remove();
      titleEl.style.display = '';
      this.node.draggable = true;
      this.isRenaming = false;
      this.dnd.list.element.focus();
    };

    const commit = async (cancelOnError: boolean) => {
      if (isCommitting) return;

      const newName = input.value;
      if (newName === oldName) {
        finish();
        return;
      }

      const message = validateFileName(newName, siblingNames);
      if (message?.severity === Severity.Error) {
        if (cancelOnError) finish();
        else showInputMessage(input, message);
        return;
      }

      isCommitting = true;
      try {
        await fileService.move(joinPath(this.data.path, oldName), joinPath(this.data.path, newName));
      } catch (error) {
        isCommitting = false;
        showInputMessage(input, { content: (error as Error).message, severity: Severity.Error });
        input.focus();
        return;
      }

      this.applyRename(oldName, newName);
      finish();

      // 바뀐 이름으로 필터를 다시 적용한다 (편집이 끝나야 제목 강조를 다시 그린다)
      if (this.dnd.list.filterText) this.dnd.list.applyFilter();
    };

    store.add(_addEventListener(input, 'keydown', (e: KeyboardEvent) => {
      e.stopPropagation(); // 목록/전역 키바인딩으로 흘러가지 않게

      if (e.key === 'Enter') {
        e.preventDefault();
        commit(false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish();
      }
    }));
    store.add(_addEventListener(input, 'input', () => {
      showInputMessage(input, input.value === oldName ? null : validateFileName(input.value, siblingNames));
    }));
    store.add(_addEventListener(input, 'blur', () => {
      commit(true);
    }));

    input.focus();
    // 파일은 확장자를 뺀 부분만 선택 (VS Code 와 동일)
    const lastDot = oldName.lastIndexOf('.');
    input.setSelectionRange(0, !this.isDirectory && lastDot > 0 ? lastDot : oldName.length);
  }

  /** 디스크 rename 이 끝난 뒤 제목, data, 하위 항목 경로, 정렬 위치를 갱신한다 */
  applyRename(oldName: string, newName: string): void {
    const oldPath = joinPath(this.data.path, oldName);
    const newPath = joinPath(this.data.path, newName);

    this.titleEl.textContent = newName;
    this.data.name = this.data.title = newName;

    // 폴더면 하위 항목들의 path(부모 폴더 경로)도 새 경로로 바꾼다
    const updatePath = (nodes: Node[]) => {
      for (const node of nodes) {
        const path = node.data?.path;
        if (path === oldPath || path?.startsWith(oldPath + '/') || path?.startsWith(oldPath + '\\')) {
          node.data.path = newPath + path.substring(oldPath.length);
        }
        updatePath(node.children);
      }
    };
    updatePath(this.children);

    // 펼침 상태는 이름 경로를 키로 저장하므로 다시 저장한다
    if (this.isDirectory) this.dnd.list.saveTreeViewState();

    // 폴더 먼저, 같은 종류끼리는 이름순 (AppService.readdir 와 같은 규칙) 으로 다시 배치
    const siblings = this.parent ? this.parent.children : this.dnd.list.nodes;
    siblings.splice(siblings.indexOf(this), 1);

    let index = siblings.findIndex(v => {
      if (!v.titleEl) return true; // blank 노드 앞
      if (this.isDirectory !== v.isDirectory) return this.isDirectory;
      return v.titleEl.textContent > newName;
    });
    if (index === -1) index = siblings.length;

    siblings.splice(index, 0, this);
    this.container.insertBefore(this.wrapper, siblings[index+1]?.wrapper ?? null);
  }

  createEdit(data: ListItemElem, level: number = 0,
    onCancel: () => void, onFinish: () => void
  ): void {
    this.id = data.id;
    this.shortenedId = data.id.substring(0, 7);
    this.type = data.type;
    this.isDirectory = data.type === 'folder';
    this.data = data;

    // this.isCollapsed = true;

    const wrapper = this.wrapper = $('.wrapper');
    const node = this.node = $('.node');

    node.style.paddingLeft = `${4+level*16}px`;

    const content = $('.content');
    const header = $('.ln-header');

    if (data.type == 'folder') {
      const arrow = $('.arrow');
      wrapper.classList.add('collapsed');
      const collapseArrow = $('a.codicon.codicon-chevron-right');
      arrow.appendChild(collapseArrow);
      header.appendChild(arrow);
    }
    content.appendChild(header);

    const body = $('.ln-body');
    const listItem = $('.list-item');

    const span = $('span.icon');
    const codicon = data.type === 'folder' ? 'folder' : 'globe';
    if (data.type !== 'folder') {
      const itemIcon = $(`a.codicon.codicon-${codicon}`);
      span.appendChild(itemIcon);
    }
    listItem.appendChild(span);

    const input = this.input = $('input.title');

    this._register(_addEventListener(input, 'focusout', (e: FocusEvent) => {
      onCancel();
    }));

    this._register(_addEventListener(input, 'keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      } else if (e.key === 'Enter') {
        onFinish();
      }
    }));

    this._register(_addEventListener(input, 'input', (e: KeyboardEvent) => {
      // validate n show message box
      const siblingNames = this.getSiblings().map(v => v.titleEl.textContent);
      showInputMessage(input, validateFileName(input.value, siblingNames));
    }));
    this._register(_addEventListener(input, 'blur', (e: UIEvent) => {

    }));
    listItem.appendChild(input);

    const titleEl = this.titleEl = $('span.title');
    titleEl.style.display = 'none';
    listItem.appendChild(titleEl);

    body.appendChild(listItem);
    content.appendChild(body);

    node.appendChild(content);
    wrapper.appendChild(node);

    if (level > 0) {
      if (data.type == 'folder') {
        const at = Array.from(this.container.children).slice(1)[0]
        this.container.insertBefore(wrapper, at || null);
      } else {
        const at = Array.from(this.container.children).slice(1).find((v) => (v as HTMLElement).dataset.type !== 'folder');
        this.container.insertBefore(wrapper, at || null);
      }
    } else {
      if (data.type == 'folder') {
        this.container.insertBefore(wrapper, Array.from(this.container.children)[0] || null);
      } else {
        const at = Array.from(this.container.children).find((v) => (v as HTMLElement).dataset.type !== 'folder');
        this.container.insertBefore(wrapper, at || null);
      }
    }

    input.focus();
  }

  createBlank(): void {
    const wrapper = this.wrapper = $('.wrapper');
    const node = this.node = $('.node.blank');
    const content = $('.content');

    const body = $('.ln-body');
    const listItem = $('.list-item');

    // is anything to do in here?

    body.appendChild(listItem);
    content.appendChild(body);

    node.appendChild(content);
    wrapper.appendChild(node);

    this.container.appendChild(wrapper);
  }
}