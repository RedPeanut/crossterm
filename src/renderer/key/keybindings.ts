import {
  appSettingsCmdId, appShortcutsCmdId, appCheckForUpdatesCmdId,
  fileReconnCmdId, fileReconnAllCmdId, fileImportCmdId, fileExportCmdId,
  editCopyCmdId, editPasteCmdId,
  listCutCmdId, listCopyCmdId, listPasteCmdId, listDeleteCmdId,
  tabAlignVerticalCmdId, tabAlignHorizontalCmdId, tabAlignTilesCmdId,
  tabCloseOthersCmdId, tabCloseAllCmdId,
  tabToggleBroadcastInputCmdId,
  termFontSizeIncreaseCmdId, termFontSizeDecreaseCmdId,
} from '../../common/Types';
import { KeybindingWeight, keybindingsRegistry } from './KeybindingsRegistry';
import { localize } from '../../common/nls';
import { getService, mainLayoutServiceId, broadcastInputServiceId, bodyLayoutServiceId, sessionPartServiceId, configurationServiceId } from '../Service';
import { ConfigurationService } from '../../common/service/ConfigurationService';
import { configurationRegistry } from '../../common/ConfigurationRegistry';
import { clamp } from '../../common/util/numbers';
import { MainLayoutService } from '../layout/MainLayout';
// import { keybindingsRegistry } from '../globals';
// import { getFocusedTerm } from '../part/term/Term';
import { Term } from '../part/content/Term';
import { getFocusedList, refreshAllLists } from '../component/List';
import { BroadcastInputService } from '../service/BroadcastInputService';
import { Group, SettingsItem, ShortcutsItem, SplitItem } from '../Types';
import { terminals, wrapper } from '../globals';
import { collectAllItems, findActiveItem, getTileRows } from '../utils';
import { BodyLayoutService } from '../layout/BodyLayout';
import { SessionPartService } from '../part/SessionPart';
import { closeAllTabs, closeOtherTabs } from '../part/tab/Tab';

/**
 * 탭 정렬(Align) contribution.
 *
 * 탭으로 묶여 있던 것까지 포함해 모든 터미널을 펼친다. 터미널 하나가 그룹 하나가 된다.
 *   vertical  : 위→아래로 쌓기 (DropOverlay의 UP/DOWN 분할과 같은 mode)
 *   horizontal: 왼→오른쪽으로 늘어놓기
 *   tiles     : 행(vertical) 안에 열(horizontal)을 넣은 격자. 행별 개수는 getTileRows가 정한다.
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: tabAlignVerticalCmdId,
  title: () => localize('command.tabAlignVertical', 'Align Tabs Vertically'),
  weight: KeybindingWeight.Core,
  handler: () => alignTabs((groups) => ({ mode: 'vertical', list: groups })),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: tabAlignHorizontalCmdId,
  title: () => localize('command.tabAlignHorizontal', 'Align Tabs Horizontally'),
  weight: KeybindingWeight.Core,
  handler: () => alignTabs((groups) => ({ mode: 'horizontal', list: groups })),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: tabAlignTilesCmdId,
  title: () => localize('command.tabAlignTiles', 'Align Tabs as Tiles'),
  weight: KeybindingWeight.Core,
  handler: () => alignTabs(buildTiles),
});

/**
 * ex. 3 -> { mode: 'vertical', list: [ [a], { mode: 'horizontal', list: [[b], [c]] } ] }
 *
 * 그룹이 하나뿐인 행은 SplitItem으로 감싸지 않고 그룹을 그대로 넣는다.
 * (list가 1개인 SplitItem은 cleanSingleSplitItemOnce가 걷어내는 형태다)
 */
function buildTiles(groups: Group[]): SplitItem {
  const rows = getTileRows(groups.length);
  if (rows.length === 1) return { mode: 'horizontal', list: groups };

  let offset = 0;
  const list = rows.map((count): SplitItem | Group => {
    const row = groups.slice(offset, offset += count);
    return row.length === 1 ? row[0] : { mode: 'horizontal', list: row };
  });
  return { mode: 'vertical', list };
}

function alignTabs(build: (groups: Group[]) => SplitItem): void {
  const items = collectAllItems(wrapper.tree);
  if (items.length === 0) return;

  // 그룹마다 터미널이 하나뿐이므로 모두 selected여야 화면에 보인다. active는 그대로 둔다.
  const groups: Group[] = items.map((item) => {
    item.selected = true;
    return [item];
  });
  wrapper.tree = build(groups);

  // 이후 처리는 DropOverlay.onDrop과 동일하다: 트리로 SessionPart를 다시 만들고 터미널 크기를 맞춘다.
  const bodyLayoutService: BodyLayoutService = getService(bodyLayoutServiceId);
  const sessionPartService: SessionPartService = getService(sessionPartServiceId);
  bodyLayoutService.recreate();
  bodyLayoutService.layout(0, 0); // not use param
  requestAnimationFrame(() => requestAnimationFrame(() => sessionPartService.fit()));
}

/**
 * 다시 연결(Reconnect / Reconnect All) contribution.
 *
 *   Reconnect    : active 탭의 원격 연결을 새로 맺는다. 연결돼 있어도 끊고 다시 연결한다.
 *   Reconnect All: 끊긴(오류, 닫힘) 원격 터미널만 다시 연결한다. 쓰고 있는 연결은 건드리지 않는다.
 * 로컬 터미널은 대상이 아니다.
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: fileReconnCmdId,
  title: () => localize('menubar.reconnect', 'Reconnect'),
  weight: KeybindingWeight.Core,
  handler: () => {
    const term = findActiveItem(wrapper.tree, 0, [])?.item.view;
    if (!(term instanceof Term)) return;
    term.reconnect();
    term.focus();
  },
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: fileReconnAllCmdId,
  title: () => localize('menubar.reconnectAll', 'Reconnect All'),
  weight: KeybindingWeight.Core,
  handler: () => {
    for (const term of Object.values(terminals) as Term[]) {
      const status = term.item.connStatus;
      if (status === 'error' || status === 'closed') term.reconnect();
    }
  },
});

/**
 * 입력 브로드캐스트 contribution.
 *
 * `mod`는 mac에서 ⌘, 그 외에서 Ctrl로 갈리므로 플랫폼 분기가 필요 없다.
 *   mac : ⌘⌥I
 *   win : Ctrl+Alt+I
 *
 * Note. mac 개발 모드에서는 electron-debug가 ⌘⌥I를 DevTools로 먼저 잡는다.
 *       main.ts에서 그 등록을 풀어주고 있다(DevTools는 F12로 계속 열린다).
 */

/**
 * 탭 닫기(Close Others / Close All) contribution.
 *
 * 그룹 구분 없이 모든 그룹의 탭이 대상이다. (Close Others는 active 탭만 남긴다)
 * 동작은 탭 우클릭 메뉴와 같다.
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: tabCloseOthersCmdId,
  title: () => localize('command.tabCloseOthers', 'Close Other Tabs'),
  weight: KeybindingWeight.Core,
  handler: () => {
    const active = findActiveItem(wrapper.tree, 0, []);
    if (active) closeOtherTabs(active.item);
  },
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: tabCloseAllCmdId,
  title: () => localize('command.tabCloseAll', 'Close All Tabs'),
  weight: KeybindingWeight.Core,
  handler: () => closeAllTabs(),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: tabToggleBroadcastInputCmdId,
  title: () => localize('menubar.toggleBroadcastInput', 'Toggle Broadcast Input'),
  weight: KeybindingWeight.Core,
  primary: 'mod+alt+i',
  handler: () => {
    const broadcastInputService: BroadcastInputService = getService(broadcastInputServiceId);
    broadcastInputService.toggleVisible();
  },
});

/**
 * 터미널 글꼴 크기 contribution.
 *
 * 앱 화면 전체를 확대하는 Zoom In/Out 대신 `terminal.fontSize` 설정값을 1씩 바꾼다.
 * 설정이 바뀌면 열려 있는 모든 터미널이 다시 그려지고(Term.applyFontOptions), settings.json 에 저장된다.
 *   mac : ⌘= / ⌘-
 *   win : Ctrl+= / Ctrl+-
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: termFontSizeIncreaseCmdId,
  title: () => localize('command.termFontSizeIncrease', 'Increase Terminal Font Size'),
  weight: KeybindingWeight.Core,
  primary: 'mod+=',
  handler: () => changeTerminalFontSize(1),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: termFontSizeDecreaseCmdId,
  title: () => localize('command.termFontSizeDecrease', 'Decrease Terminal Font Size'),
  weight: KeybindingWeight.Core,
  primary: 'mod+-',
  handler: () => changeTerminalFontSize(-1),
});

/** `terminal.fontSize` 를 delta 만큼 바꾼다. 스키마의 최솟값/최댓값을 넘지 않는다. */
async function changeTerminalFontSize(delta: number): Promise<void> {
  const key = 'terminal.fontSize';
  const schema = configurationRegistry.getConfigurationProperties()[key];
  const configurationService: ConfigurationService = getService(configurationServiceId);
  const current = await configurationService.getValue<number>(key) ?? schema.default as number;
  const next = clamp(current + delta, schema.minimum ?? -Infinity, schema.maximum ?? Infinity);
  if (next !== current) await configurationService.updateValue(key, next);
}

/**
 * "Keyboard Shortcuts" 기능의 contribution.
 *
 * 커맨드 등록은 MainLayout(부트스트랩)이 아니라 기능이 사는 이 파일에서 한다.
 * MainLayout은 서비스를 만들고 이 파일을 import 하기만 하면 된다.
 * (VSCode도 workbench 부트스트랩이 contrib 파일들을 import 하는 구조)
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: appSettingsCmdId,
  title: () => localize('menubar.settings', 'Settings'),
  weight: KeybindingWeight.Core,
  primary: 'mod+,',
  handler: () => {
    const new_one: SettingsItem = {
      uid: 'settings',
      kind: 'settings',
      selected: true,
      active: true,
    };

    const bodyLayoutService: BodyLayoutService = getService(bodyLayoutServiceId);
    bodyLayoutService.openItem(new_one);
  },
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: appShortcutsCmdId,
  title: () => localize('command.keyboardShortcuts', 'Keyboard Shortcuts'),
  weight: KeybindingWeight.Core,
  primary: 'mod+k mod+s',
  handler: () => {
    const new_one: ShortcutsItem = {
      uid: 'shortcuts',
      kind: 'shortcuts',
      selected: true,
      active: true,
    };

    const bodyLayoutService: BodyLayoutService = getService(bodyLayoutServiceId);
    bodyLayoutService.openItem(new_one);
  },
});

/**
 * 가져오기 contribution.
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: fileImportCmdId,
  title: () => localize('menubar.import', 'Import'),
  weight: KeybindingWeight.Core,
  handler: () => {
    (getService(mainLayoutServiceId) as MainLayoutService).showPopup('import', {
      // 내보내기 파일을 세션 폴더, settings.json 으로 되돌린다 (main 의 ImportService)
      onLoad: (filePath: string) => window.ipc.invoke('app import load', filePath),
      onImport: async (filePath: string, itemIds: string[], onExist: string, log: (line: string) => void) => {
        const lines: string[] = await window.ipc.invoke('app import', filePath, itemIds, onExist);
        lines.forEach(line => log(line));
        if (itemIds.includes('sessions')) await refreshAllLists();
      },
    });
  },
});

/**
 * 업데이트 확인 contribution. 확인과 결과 팝업은 main 의 UpdateService 가 한다.
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: appCheckForUpdatesCmdId,
  title: () => localize('menubar.checkForUpdates', 'Check for Updates...'),
  weight: KeybindingWeight.Core,
  handler: () => window.ipc.invoke('update check'),
});

/**
 * 내보내기 contribution.
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: fileExportCmdId,
  title: () => localize('menubar.export', 'Export'),
  weight: KeybindingWeight.Core,
  handler: () => {
    (getService(mainLayoutServiceId) as MainLayoutService).showPopup('export', {
      // 세션 폴더, settings.json, 앱 상태(sqlite)를 하나의 JSON 으로 묶는다 (main 의 ExportService)
      onExport: async (filePath: string, log: (line: string) => void) => {
        const lines: string[] = await window.ipc.invoke('app export', filePath);
        lines.forEach(line => log(line));
      },
    });
  },
});

/**
 * 복사/붙여넣기 contribution.
 *
 * 터미널과 일반 입력 필드를 한 커맨드가 모두 처리한다.
 * `when` 절의 역할은 "이 키를 가져갈 것인가(=preventDefault)"를 정하는 것이고,
 * 실제로 무엇을 복사할지는 핸들러가 판단한다.
 */

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: editCopyCmdId,
  title: () => localize('menubar.copy', 'Copy'),
  weight: KeybindingWeight.Core,
  primary: 'mod+c',
  // 터미널 밖이거나, 터미널 안이어도 선택 영역이 있을 때만 이 키를 가져간다.
  // 터미널에 포커스가 있는데 선택이 없으면 매칭되지 않으므로 xterm으로 그대로 흘러가 SIGINT가 된다.
  when: '!terminalFocused || terminalHasSelection',
  handler: () => copy(),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: editPasteCmdId,
  title: () => localize('menubar.paste', 'Paste'),
  weight: KeybindingWeight.Core,
  primary: 'mod+v',
  handler: () => paste(),
});

/**
 * 지금 포커스를 갖고 있는 터미널. 없으면 undefined.
 * document.activeElement에서 가장 가까운 `.term`을 찾아 uid로 역조회한다.
 */
function getFocusedTerm(): Term | undefined {
  const el = (document.activeElement as HTMLElement | null)?.closest('.term') as HTMLElement | null;
  return el ? terminals[el.id] : undefined;
}

function copy(): void {
  const text = getFocusedTerm()?.xterm?.getSelection() || getDomSelection();
  if (text) window.ipc.send('clipboard write text', text);
}

/**
 * 현재 선택된 텍스트.
 *
 * Note. document.execCommand('copy')를 쓰지 않는다. 네이티브 메뉴 클릭은 IPC를 거쳐 들어오므로
 *       renderer 입장에서는 user gesture가 아니고, 그러면 execCommand가 무시될 수 있다.
 */
function getDomSelection(): string {
  const el = document.activeElement;
  // input/textarea의 선택은 window.getSelection()으로 잡히지 않는다.
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.value.substring(el.selectionStart ?? 0, el.selectionEnd ?? 0);
  }
  return window.getSelection()?.toString() ?? '';
}

async function paste(): Promise<void> {
  const text = await window.ipc.invoke('clipboard read text') as string;
  if (!text) return;

  const term = getFocusedTerm();
  if (term?.xterm) {
    // xterm이 bracketed paste mode까지 처리해서 onData로 흘려준다.
    term.xterm.paste(text);
    return;
  }
  // 입력 필드에는 insertText로 넣어야 undo 스택이 유지된다.
  document.execCommand('insertText', false, text);
}

/**
 * 세션 목록 잘라내기/복사/붙여넣기/삭제.
 *
 * 목록에 포커스가 있을 때(listFocus)만 동작한다. Contrib weight 라서 같은 키(mod+c, mod+v)의
 * Core 커맨드(editCopyCmdId, editPasteCmdId)보다 먼저 매칭되고, 그 밖에서는 기존 커맨드가 그대로 동작한다.
 */
keybindingsRegistry.registerCommandAndKeybindingRule({
  id: listCutCmdId,
  title: () => localize('command.listCut', 'Cut List Items'),
  weight: KeybindingWeight.Contrib,
  primary: 'mod+x',
  when: 'listFocus',
  handler: () => getFocusedList()?.cutSelected(),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: listCopyCmdId,
  title: () => localize('command.listCopy', 'Copy List Items'),
  weight: KeybindingWeight.Contrib,
  primary: 'mod+c',
  when: 'listFocus',
  handler: () => getFocusedList()?.copySelected(),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: listPasteCmdId,
  title: () => localize('command.listPaste', 'Paste into List'),
  weight: KeybindingWeight.Contrib,
  primary: 'mod+v',
  when: 'listFocus',
  handler: () => getFocusedList()?.pasteToFocused(),
});

keybindingsRegistry.registerCommandAndKeybindingRule({
  id: listDeleteCmdId,
  title: () => localize('command.listDelete', 'Delete List Items'),
  weight: KeybindingWeight.Contrib,
  primary: 'delete',
  mac: 'mod+backspace',
  when: 'listFocus',
  handler: () => getFocusedList()?.deleteSelected(),
});
