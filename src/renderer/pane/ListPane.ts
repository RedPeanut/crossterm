import { localize } from "../../common/nls";
import { renderer } from "..";
import { ListItemElem } from "../../common/Types";
import { RenderTerminalItem } from "../Types";
import { wrapper } from "../globals";
import { List } from "../component/List";
import { BodyLayoutService } from "../layout/BodyLayout";
import { MainLayoutService } from "../layout/MainLayout";
import { Pane, PaneOptions } from "../Pane";
import { SessionPartService } from "../part/SessionPart";
import { SidebarPartService } from "../part/SidebarPart";
import { getService, bodyLayoutServiceId, sessionPartServiceId, sidebarPartServiceId, mainLayoutServiceId, configurationServiceId } from "../Service";
import { $, _addEventListener } from "../util/dom";
import { findActiveItem } from "../utils";
import * as utils from "../utils";
import { v4 as uuidv4 } from 'uuid';
import { ConfigurationService } from "../../common/service/ConfigurationService";

export class ListPane extends Pane {

  override layout(offset: number, size: number) {
    // console.log(`layout is called .., offset = ${offset}, size = ${size}`);
    this.list.setScrollVisibility();
    this.list.scheduleScrollHide();
  }

  list: List;
  /** 선택이 바뀔 때 호출된다. 선택이 없거나 여러 개면 undefined 를 넘긴다. */
  onSelectionChange: ((item: ListItemElem | undefined) => void) | undefined;

  constructor(parent: HTMLElement, options: PaneOptions) {
    super(parent, options);
    this.element.classList.add('list');
    this.minimumSize = Pane.HEADER_SIZE;
    // this.sizeType = 'fill_parent';
  }

  renderHeader(container: HTMLElement): void {

    const arrow = $('.arrow');
    const right = $('a.codicon.codicon-chevron-right');
    arrow.appendChild(right);
    this._register(_addEventListener(arrow, 'click', (e: MouseEvent) => {
      this.expanded = !this.expanded;
      (getService(sidebarPartServiceId) as SidebarPartService).layout(null, null);
    }));
    this.header.appendChild(arrow);

    const title = $('h3.title');
    title.textContent = localize('listPane.title', 'LIST');
    this.header.appendChild(title);

    const div = $('div.actions');
    const ul = $('ul');
    const items = [
      {
        title: localize('listPane.newSession', 'New Session...'), icon: 'new-file',
        click: () => {
          this.list.addNode('session');
        }
      },
      {
        title: localize('list.newFolder', 'New Folder...'), icon: 'new-folder',
        click: () => {
          this.list.addNode('folder');
        }
      },
      {
        title: localize('listPane.collapseFolders', 'Collapse Folders in Sessions'), icon: 'collapse-all',
        click: async () => {
          this.list.collapseAll();
          // const configurationService = getService(configurationServiceId) as ConfigurationService;
          // console.log(await configurationService.getValue('locale'));
          // await configurationService.updateValue('locale', 'ko');
          // (getService(propertiesDialogId) as PropertiesDialog).show();
          // (getService(mainLayoutServiceId) as MainLayoutService).showPopup('sample');
          // (getService(mainLayoutServiceId) as MainLayoutService).showPopup('properties');
          // (getService(mainLayoutServiceId) as MainLayoutService).showDialog();
        }
      }
    ];

    for (let i = 0; i < items.length; i++) {
      let li = $('li');
      let a = $('a');
      a.title = items[i].title;
      a.classList.add('codicon', 'codicon-' + items[i].icon);
      this._register(_addEventListener(a, 'click', items[i].click));
      li.appendChild(a);
      ul.appendChild(li);
    }

    div.appendChild(ul);
    this.header.appendChild(div);
  }

  /** 세션마다 새 터미널 탭을 열고 연결한다. 첫 번째 탭이 선택된다 */
  openSessions(items: ListItemElem[]): void {
    const tabs: RenderTerminalItem[] = items.map(item => ({
      kind: 'terminal',
      title: item.title,

      type: item.type,
      url: item.url,
      uid: uuidv4(),
    }));

    const bodyLayoutService: BodyLayoutService = getService(bodyLayoutServiceId);
    bodyLayoutService.openItems(tabs);
  }

  renderBody(container: HTMLElement): void {
    // 위: 필터 입력란, 아래: 목록 (목록의 스크롤바가 필터 위로 올라오지 않게 따로 감싼다)
    const filterBox = $('.filter');
    const input = $('input.filter-input') as HTMLInputElement;
    input.type = 'text';
    input.spellcheck = false;
    input.placeholder = localize('listPane.filter', 'Filter Sessions');
    input.setAttribute('aria-label', input.placeholder);
    const clear = $('a.codicon.codicon-close.filter-clear');
    clear.title = localize('listPane.clearFilter', 'Clear Filter');
    filterBox.appendChild(input);
    filterBox.appendChild(clear);
    this.body.appendChild(filterBox);

    const listContainer = $('.list-container');
    this.body.appendChild(listContainer);

    const empty = $('.filter-empty');
    empty.textContent = localize('listPane.noResults', 'No matching sessions.');
    listContainer.appendChild(empty);

    // draw list in body
    const list = this.list = new List(listContainer,
      renderer.sessions, // list: ListItemElem[]
      renderer.treeViewState,
      (e: MouseEvent, id: string) => {

      }, // onClick
      (e: MouseEvent, id: string) => {
        const item: ListItemElem | undefined = utils.flatten(renderer.sessions).find((item) => item.id === id);
        if (item) this.openSessions([item]);
      }, // onDblClick
      (items: ListItemElem[]) => {
        this.onSelectionChange?.(items.length === 1 ? items[0] : undefined);
      } // onSelectionChange
    );
    list.filterInput = input;
    list.onOpen = (items) => this.openSessions(items);
    list.onFilterChange = (hasResults) => {
      empty.classList.toggle('visible', !hasResults);
      filterBox.classList.toggle('has-value', input.value.length > 0);
    };
    list.create();

    this._register(_addEventListener(input, 'input', () => {
      list.setFilter(input.value);
      filterBox.classList.toggle('has-value', input.value.length > 0);
    }));

    this._register(_addEventListener(input, 'keydown', (e: KeyboardEvent) => {
      // 전역 키바인딩으로 흘러가지 않게 한다
      e.stopPropagation();

      switch (e.key) {
        case 'Escape':
          e.preventDefault();
          list.clearFilter();
          break;

        // 아래 화살표는 첫 항목으로, Enter 는 첫 세션으로 이동한다 (한 번 더 Enter 하면 열린다)
        case 'ArrowDown':
        case 'Enter': {
          const nodes = list.getVisibleNodes();
          const target = e.key === 'Enter' ? nodes.find(v => !v.isDirectory) ?? nodes[0] : nodes[0];
          if (!target) break;
          e.preventDefault();
          list.element.focus();
          list.focusNode(target);
          break;
        }
      }
    }));

    this._register(_addEventListener(clear, 'click', () => {
      list.clearFilter();
      input.focus();
    }));
  }

}