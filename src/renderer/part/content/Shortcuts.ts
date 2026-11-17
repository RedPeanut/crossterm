import { $, append, clearNode, _addEventListener } from '../../util/dom';
import { TabContent } from './Types';
import { Disposable, DisposableStore } from '../../../common/base/lifecycle';
import { localize } from '../../../common/nls';
import { UserKeybindingEntry, UserKeybindingsService } from '../../../common/service/UserKeybindingsService';
import { getService, keybindingServiceId, userKeybindingsServiceId } from '../../Service';
import { ShortcutsItem } from '../../Types';
import { Chord } from '../../key/Keybinding';
import { changeKeybinding, findConflicts, resetKeybinding } from '../../key/KeybindingsEditorModel';
import { KeybindingListItem, KeybindingService } from '../../service/KeybindingService';

/** 표의 한 줄 */
interface ShortcutRow {
  readonly item: KeybindingListItem;
  readonly element: HTMLElement;
  /** 키 녹화 중에는 이 칸의 라벨을 숨기고 입력창을 띄운다. */
  readonly keybindingCell: HTMLElement;
  /** 검색 대상 문자열 (소문자) */
  readonly searchText: string;
}

/** 진행 중인 키 녹화 */
interface Recording {
  readonly row: ShortcutRow;
  /** 단축키 정지(suspendDispatch), 입력창 리스너, 입력창 제거를 함께 묶는다. */
  readonly store: DisposableStore;
}

/**
 * 키보드 단축키 탭.
 * 상단 검색창 / 커맨드별 단축키 표로 구성한다. 행을 더블클릭하거나 Enter 를 누르면 키를 녹화해 바꾸고,
 * 결과는 keybindings.json 에 저장한다. 저장하면 `onDidUpdateKeybindings`가 다시 그리게 한다.
 *
 * 편집 규칙(기본 단축키 제거 룰, 사용자 항목 교체 등)은 `KeybindingsEditorModel`이 갖고 있고,
 * 여기서는 화면과 입력만 다룬다.
 */
export class Shortcuts extends Disposable implements TabContent {

  parent: HTMLElement;
  element: HTMLElement;
  item: ShortcutsItem;

  private readonly keybindingService: KeybindingService = getService(keybindingServiceId);
  private readonly userKeybindingsService: UserKeybindingsService = getService(userKeybindingsServiceId);

  private search: HTMLInputElement;
  private rowsContainer: HTMLElement;
  private emptyMessage: HTMLElement;
  private rows: ShortcutRow[] = [];
  private recording: Recording | undefined;
  /** 다음 render 뒤 포커스를 줄 커맨드. 저장 후 다시 그려도 편집하던 줄에 머물게 한다. */
  private focusAfterRender: string | undefined;

  constructor(parent: HTMLElement, item: ShortcutsItem) {
    super();
    this.parent = parent;
    this.item = item;
  }

  create(): HTMLElement {
    const el = this.element = $('.shortcuts');
    if (this.item.selected) el.classList.add('selected');
    if (this.item.active) el.classList.add('active');

    const header = append(el, $('.header'));
    const search = this.search = append(header, $<HTMLInputElement>('input.search'));
    search.type = 'search';
    search.placeholder = localize('shortcuts.search.placeholder', 'Search keybindings');
    this._register(_addEventListener(search, 'input', () => this.filter()));

    const table = append(el, $('.table'));
    const columns = append(table, $('.table-header'));
    append(columns, $('.cell.actions'));
    append(columns, $('.cell')).textContent = localize('shortcuts.column.command', 'Command');
    append(columns, $('.cell')).textContent = localize('shortcuts.column.keybinding', 'Keybinding');
    append(columns, $('.cell')).textContent = localize('shortcuts.column.when', 'When');
    append(columns, $('.cell')).textContent = localize('shortcuts.column.source', 'Source');

    const rowsContainer = this.rowsContainer = append(table, $('.rows'));
    this.emptyMessage = append(table, $('.empty'));
    this.emptyMessage.textContent = localize('shortcuts.search.noResults', 'No keybindings found');

    // 행은 다시 그릴 때마다 새로 만들므로 리스너는 컨테이너 한 곳에서 위임 처리한다.
    this._register(_addEventListener(rowsContainer, 'click', (e: MouseEvent) => this.onClick(e)));
    this._register(_addEventListener(rowsContainer, 'dblclick', (e: MouseEvent) => {
      const row = this.rowOf(e.target);
      if (row) {
        this.startRecording(row);
      }
    }));
    this._register(_addEventListener(rowsContainer, 'keydown', (e: KeyboardEvent) => this.onRowKeyDown(e)));

    this._register(this.keybindingService.onDidUpdateKeybindings(() => this.render()));
    // 녹화 중에 탭이 닫혀도 단축키 정지가 풀리도록 한다.
    this._register({ dispose: () => this.endRecording() });

    this.render();
    return el;
  }

  fit(): void {}

  private render(): void {
    this.endRecording();
    const scrollTop = this.rowsContainer.scrollTop;
    const focusCommand = this.focusAfterRender ?? this.rowOf(document.activeElement)?.item.command;
    this.focusAfterRender = undefined;

    const modified = modifiedCommands(this.keybindingService.getUserKeybindingEntries());
    const items = this.keybindingService.getKeybindingListItems()
      .sort((a, b) => a.title.localeCompare(b.title));

    clearNode(this.rowsContainer);
    this.rows = items.map(item => this.renderRow(item, modified.has(item.command)));
    this.filter();

    this.rowsContainer.scrollTop = scrollTop;
    if (focusCommand) {
      this.rows.find(row => row.item.command === focusCommand)?.element.focus();
    }
  }

  private renderRow(item: KeybindingListItem, modified: boolean): ShortcutRow {
    const { command, title, keybinding } = item;
    const element = append(this.rowsContainer, $('.row'));
    element.tabIndex = 0;
    element.classList.toggle('modified', modified);

    const actions = append(element, $('.cell.actions'));
    const change = append(actions, $<HTMLButtonElement>('button.row-change.codicon.codicon-edit'));
    change.title = localize('shortcuts.change', 'Change Keybinding');
    const reset = append(actions, $<HTMLButtonElement>('button.row-reset.codicon.codicon-discard'));
    reset.title = localize('settings.resetToDefault', 'Reset to Default');

    const titleCell = append(element, $('.cell.title'));
    titleCell.textContent = title;
    titleCell.title = command;

    const keybindingCell = append(element, $('.cell.keybinding'));
    append(keybindingCell, $('span.keybinding-label')).textContent = keybinding?.label ?? '';

    const when = keybinding?.when?.serialize() ?? '';
    append(element, $('.cell.when')).textContent = when;

    const source = !keybinding ? ''
      : keybinding.isDefault ? localize('shortcuts.source.default', 'Default')
        : localize('shortcuts.source.user', 'User');
    append(element, $('.cell.source')).textContent = source;

    const searchText = [title, command, keybinding?.label, keybinding?.chords.join(' '), when, source].join('\n').toLowerCase();
    return { item, element, keybindingCell, searchText };
  }

  private filter(): void {
    const text = this.search.value.trim().toLowerCase();
    let visibleCount = 0;
    for (const row of this.rows) {
      const visible = row.searchText.includes(text);
      row.element.style.display = visible ? '' : 'none';
      visibleCount += visible ? 1 : 0;
    }
    this.emptyMessage.style.display = visibleCount === 0 ? '' : 'none';
  }

  private onClick(e: MouseEvent): void {
    const row = this.rowOf(e.target);
    const button = (e.target as Element | null)?.closest('button');
    if (!row || !button) {
      return;
    }
    if (button.classList.contains('row-change')) {
      this.startRecording(row);
    } else if (button.classList.contains('row-reset')) {
      this.focusAfterRender = row.item.command;
      void this.save(resetKeybinding(this.keybindingService.getUserKeybindingEntries(), row.item.command));
    }
  }

  /** 행에 포커스가 있을 때: Enter 로 녹화 시작, 위/아래 화살표로 이동 */
  private onRowKeyDown(e: KeyboardEvent): void {
    const row = this.rowOf(e.target);
    if (!row || e.target !== row.element) {
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      this.startRecording(row);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const visible = this.rows.filter(r => r.element.style.display !== 'none');
      const next = visible[visible.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1)];
      next?.element.focus();
    }
  }

  private rowOf(target: EventTarget | null): ShortcutRow | undefined {
    const element = target instanceof Element ? target.closest('.row') : null;
    return element ? this.rows.find(row => row.element === element) : undefined;
  }

  /**
   * 키 녹화를 시작한다.
   * 녹화하는 동안은 `suspendDispatch`로 앱 단축키를 멈춰, `mod+c` 같은 키도 커맨드가 아니라 입력창으로 오게 한다.
   * 확정, 취소(Esc), blur, 다시 그리기, 탭 닫기 중 어느 경로로 끝나도 `endRecording`이 정지를 푼다.
   */
  private startRecording(row: ShortcutRow): void {
    this.endRecording();

    const store = new DisposableStore();
    store.add(this.keybindingService.suspendDispatch());

    const cell = row.keybindingCell;
    cell.classList.add('recording');
    const input = append(cell, $<HTMLInputElement>('input.keybinding-recorder'));
    input.readOnly = true;
    input.placeholder = localize('shortcuts.recorder.placeholder', 'Press desired key combination and then press Enter');
    const message = append(cell, $('.recorder-message'));

    const chords: string[] = [];
    const labels: string[] = [];

    store.add(_addEventListener(input, 'keydown', (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const chord = Chord.fromKeyboardEvent(e);
      const dispatch = chord?.toDispatchString();
      if (!chord || !dispatch) {
        return; // 알 수 없는 키, 또는 수식 키만 누른 상태
      }
      const plain = !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey;
      if (plain && dispatch === 'escape') {
        this.endRecording();
        row.element.focus();
        return;
      }
      if (plain && dispatch === 'enter') {
        if (chords.length > 0) {
          this.commit(row, chords);
        }
        return;
      }

      // 최대 2 chord. 세 번째 키는 처음부터 다시 받는다.
      if (chords.length >= 2) {
        chords.length = 0;
        labels.length = 0;
      }
      chords.push(dispatch);
      labels.push(chord.toLabel());
      input.value = labels.join(' ');

      const conflicts = findConflicts(this.rows.map(r => r.item), chords, row.item.command);
      message.textContent = conflicts.length === 0 ? ''
        : localize('shortcuts.recorder.conflicts', '{0} existing command(s) have this keybinding', conflicts.length);
      message.title = conflicts.map(conflict => conflict.title).join('\n');
    }));
    store.add(_addEventListener(input, 'blur', () => this.endRecording()));
    store.add({
      dispose: () => {
        input.remove();
        message.remove();
        cell.classList.remove('recording');
      },
    });

    this.recording = { row, store };
    input.focus();
  }

  private endRecording(): void {
    const recording = this.recording;
    this.recording = undefined; // dispose 중 blur 가 다시 불러도 한 번만 정리한다.
    recording?.store.dispose();
  }

  private commit(row: ShortcutRow, chords: readonly string[]): void {
    const entries = changeKeybinding(this.keybindingService.getUserKeybindingEntries(), row.item, chords);
    this.focusAfterRender = row.item.command;
    this.endRecording();
    // 내용이 그대로면 저장해도 다시 그리지 않으므로 여기서 포커스를 돌려둔다.
    row.element.focus();
    void this.save(entries);
  }

  private async save(entries: readonly UserKeybindingEntry[]): Promise<void> {
    try {
      await this.userKeybindingsService.setKeybindings(entries);
    } catch (err) {
      console.error('[keybindings] cannot save user keybindings', err);
    }
  }
}

/** keybindings.json 에 항목(추가 또는 `-` 제거 룰)이 있는 커맨드. 되돌리기 버튼을 보여줄 대상이다. */
function modifiedCommands(entries: readonly UserKeybindingEntry[]): Set<string> {
  return new Set(entries.map(entry => entry.command.startsWith('-') ? entry.command.substring(1) : entry.command));
}
