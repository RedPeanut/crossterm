import { localize } from '../../../common/nls';
import { $, _addEventListener } from '../../util/dom';
// import { ConnStatus, RenderTerminalItem } from '../../../common/Types';
import { ConnStatus, RenderTerminalItem } from '../../Types';
import { TabContent } from "./Types";
import { v4 as uuidv4 } from 'uuid';
import 'xterm/css/xterm.css';
import { Terminal as xterm } from 'xterm'
import { FitAddon } from 'xterm-addon-fit';
import { WebLinksAddon } from 'xterm-addon-web-links';
import { terminals } from '../../globals';
// import { ContextKey } from '../../../common/key/ContextKey';
import { ContextKeyService } from '../../service/ContextKeyService';
import { broadcastInputServiceId, configurationServiceId, contextKeyServiceId, getService, sessionPartServiceId, statusbarPartServiceId } from '../../Service';
import { StatusbarPartService } from '../StatusbarPart';
import { SessionPartService } from '../SessionPart';
import { ContextKey } from '../../key/ContextKey';
import { terminalFocusedContextKeyName, terminalHasSelectionContextKeyName } from '../../key/contextKeys';
import { TermResizeOverlay } from '../term/TermResizeOverlay';
import { TermScrollbar } from '../term/TermScrollbar';
// import { terminalFocusedContextKeyName, terminalHasSelectionContextKeyName } from './TerminalContextKeys';
import { Disposable } from '../../../common/base/lifecycle';
import { BroadcastInputService } from '../../service/BroadcastInputService';
import { getTerminalTheme, onDidChangeTheme } from '../term/terminalTheme';
import { ConfigurationService } from '../../../common/service/ConfigurationService';

export class Term extends Disposable implements TabContent {
  parent: HTMLElement;
  item: RenderTerminalItem;
  element: HTMLElement;

  uid: string;
  xterm: xterm | null = null;
  fitAddon: FitAddon;

  statusbarPartService: StatusbarPartService | null = null;

  /** 이 터미널 하위에서만 유효한 context. */
  scopedContextKeyService: ContextKeyService;
  terminalFocused: ContextKey<boolean>;
  terminalHasSelection: ContextKey<boolean>;

  onConnected: ((...args: unknown[]) => void) | null = null;
  onError: ((...args: unknown[]) => void) | null = null;
  onClosed: ((...args: unknown[]) => void) | null = null;
  offConnected: any = null;
  offError: any = null;
  offClosed: any = null;

  resizeOverlay: TermResizeOverlay | null = null;
  scrollbar: TermScrollbar | null = null;
  broadcastInputIcon: HTMLElement;

  /** 비동기 작업(설정 읽기)이 끝났을 때 이미 닫힌 터미널인지 확인하는 용도 */
  disposed: boolean = false;

  constructor(parent: HTMLElement, item: RenderTerminalItem) {
    super();
    this.parent = parent;
    this.item = item;
    this.uid = uuidv4();
    this.fitAddon = new FitAddon();
  }

  create(): HTMLElement {
    const el = this.element = $('.term');
    const item = this.item;
    if (item.selected) el.classList.add('selected');
    if (item.active) el.classList.add('active');
    el.id = this.uid;

    this.resizeOverlay = this._register(new TermResizeOverlay(el));

    // 이 터미널 하위에서만 보이는 context를 만들고, 포커스 상태를 노출한다.
    // keydown은 xterm의 textarea에서 올라오는데 그게 이 element 안에 있으므로,
    // KeybindingService가 DOM을 거슬러 올라가며 이 context를 찾게 된다.
    const contextKeyService: ContextKeyService = getService(contextKeyServiceId);
    this.scopedContextKeyService = this._register(contextKeyService.createScoped(el));
    this.terminalFocused = this.scopedContextKeyService.createKey<boolean>(terminalFocusedContextKeyName, false);
    this.terminalHasSelection = this.scopedContextKeyService.createKey<boolean>(terminalHasSelectionContextKeyName, false);

    // xterm 5.x에는 onFocus/onBlur 이벤트가 없어서 DOM 이벤트로 잡는다.
    // (focus/blur와 달리 focusin/focusout은 버블링되므로 textarea의 포커스도 여기서 받는다)
    this._register(_addEventListener(el, 'focusin', () => {
      this.terminalFocused.set(true);

      // 터미널 영역을 클릭(또는 포커스)해도 탭이 활성화되도록 한다.
      // SessionPart는 레이아웃 recreate 때 다시 만들어지므로 매번 조회한다.
      const sessionPartService: SessionPartService = getService(sessionPartServiceId);
      sessionPartService.setActiveTab(this.item);
    }));
    this._register(_addEventListener(el, 'focusout', (e: FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (next && el.contains(next)) return; // 터미널 내부에서의 포커스 이동은 무시
      this.terminalFocused.set(false);
    }));

    // this._register(_addEventListener(el, 'focusin', () => this.terminalFocused.set(true)));
    // this._register(_addEventListener(el, 'focusout', (e: FocusEvent) => {
    //   const next = e.relatedTarget as Node | null;
    //   if (next && el.contains(next)) return; // 터미널 내부에서의 포커스 이동은 무시
    //   this.terminalFocused.set(false);
    // }));

    const broadcastIcon = this.broadcastInputIcon = $('a.codicon.codicon-broadcast.broadcast-toggle');

    // mousedown을 막지 않으면 아이콘을 누르는 순간 터미널이 포커스를 잃는다.
    this._register(_addEventListener(broadcastIcon, 'mousedown', (e: MouseEvent) => e.preventDefault()));
    this._register(_addEventListener(broadcastIcon, 'click', (e: MouseEvent) => {
      e.stopPropagation();
      const broadcastInputService: BroadcastInputService = getService(broadcastInputServiceId);
      broadcastInputService.toggleTerminal(this.uid);
    }));
    el.appendChild(broadcastIcon);

    const broadcastInputService: BroadcastInputService = getService(broadcastInputServiceId);
    this._register(broadcastInputService.onDidChange(() => this.updateBroadcastInputState()));
    this.updateBroadcastInputState();

    return el;
  }

  createTerminal(): void {

    if (terminals[this.uid]) return;

    window.ipc.send('terminal new', this.terminalArgs());

    // 상태바는 SessionPart보다 늦게 생성되므로 여기(터미널 생성 시점)에서 가져온다.
    this.statusbarPartService = getService(statusbarPartServiceId);

    const _xterm = new xterm({
      theme: getTerminalTheme(),
    });
    // Load WebLinksAddon on terminal, this is all that's needed to get web links
    // working in the terminal.
    _xterm.loadAddon(new WebLinksAddon());
    _xterm.loadAddon(this.fitAddon);
    _xterm.open(document.getElementById(this.uid) as HTMLElement);
    _xterm.onKey((e) => this.onKey(e));
    // 선택 영역 유무를 context로 노출한다. 복사 커맨드가 이 키로 "키를 가져갈지"를 판단한다.
    _xterm.onSelectionChange(() => this.terminalHasSelection.set(_xterm.hasSelection()));
    _xterm.onData((e) => this.onData(e));
    _xterm.onResize(({cols, rows}) => {
      window.ipc.send('terminal resize', { uid: this.uid, cols, rows });
      this.resizeOverlay?.show(cols, rows);
      this.updateStatusbar();
      // 렌더러가 새 크기를 반영한 뒤에 셀 크기를 읽어야 하므로 다음 프레임에 맞춘다.
      requestAnimationFrame(() => this.syncTextAreaToCursor());
    });
    _xterm.onCursorMove(() => this.updateStatusbar());
    // this.fitAddon.fit();
    requestAnimationFrame(() => requestAnimationFrame(() => this.fitAddon.fit()));

    this.xterm = this._register(_xterm);
    this.scrollbar = this._register(new TermScrollbar(this.element, _xterm));
    this._register(onDidChangeTheme(() => { _xterm.options.theme = getTerminalTheme(); }));
    // 글꼴 설정은 비동기로 읽으므로 생성 직후 한 번 적용하고, 설정이 바뀌면 다시 적용한다.
    const configurationService: ConfigurationService = getService(configurationServiceId);
    void this.applyFontOptions(configurationService);
    this._register(configurationService.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('terminal.fontSize')) {
        void this.applyFontOptions(configurationService);
      }
    }));
    if (this.item.type === 'remote')
      this.writeConnecting();

    terminals[this.uid] = this;

    // register SSH lifecycle listeners (remote only)
    if (this.item.type === 'remote') {
      this.onConnected = (...args: unknown[]) => {
        const uid = args[1] as string;
        if (uid !== this.uid) return;
        this.setConnStatus('connected');
        this.xterm.write('Connection established.\r\n');
      };

      this.onError = (...args: unknown[]) => {
        console.log('onError is occured .., ...args =', ...args);
        const [ , uid, message ] = args; // as { uid: string; message: string };
        if (uid !== this.uid) return;
        this.setConnStatus('error');
        // toast.show(`SSH 연결 오류: ${message}`, 'error', 5000);
        const reason = message instanceof Error ? message.message : message ? String(message) : '';
        this.xterm.write(reason ? `Connection failed: ${reason}\r\n` : 'Connection failed.\r\n');
      };

      this.onClosed = (...args: unknown[]) => {
        const uid = args[1] as string;
        if (uid !== this.uid) return;
        this.setConnStatus('closed');
        this.writeLine('Connection Closed.');
      };

      // this.offConnected = window.ipc.on('terminal connected', this.onConnected);
      // this.offError = window.ipc.on('terminal error', this.onError);
      // this.offClosed = window.ipc.on('terminal closed', this.onClosed);
      this._register(window.ipc.on('terminal connected', this.onConnected));
      this._register(window.ipc.on('terminal error', this.onError));
      this._register(window.ipc.on('terminal closed', this.onClosed));
    }
  }

  onKey(e: { key: string; domEvent: KeyboardEvent }) {
    const printable: boolean = !e.domEvent.altKey && !e.domEvent.ctrlKey && !e.domEvent.metaKey;
  }

  /** main 에 넘길 터미널 정보. 함수/DOM 처럼 IPC 로 넘길 수 없는 값은 뺀다 */
  terminalArgs() {
    return {
      ...this.item,
      uid: this.uid,

      // remove object when pass ipc
      view: null,
      connStatus: null,
      onConnStatusChange: null,
    };
  }

  writeConnecting(): void {
    this.writeLine(`Connecting to ${this.item.url.host}:${this.item.url.port}...`);
  }

  /** 앞서 받은 출력을 다 그린 뒤, 커서가 줄 중간이면(예: 'exit' 뒤) 줄을 바꾸고 한 줄을 찍는다. */
  writeLine(text: string): void {
    this.xterm?.write('', () => {
      const newline = this.xterm && this.xterm.buffer.active.cursorX > 0 ? '\r\n' : '';
      this.xterm?.write(`${newline}${text}\r\n`);
    });
  }

  /**
   * 같은 탭에서 원격 연결을 새로 맺는다. 연결 중이거나 연결돼 있으면 main 이 먼저 끊는다.
   * 화면 내용은 지우지 않고 그 아래에 이어서 출력한다.
   */
  reconnect(): void {
    if (this.item.type !== 'remote' || !this.xterm || this.disposed) return;

    this.setConnStatus('connecting');
    this.writeConnecting();
    window.ipc.send('terminal reconnect', this.terminalArgs());
    // 크기가 그대로면 onResize 가 오지 않으므로 새 연결에 현재 크기를 알려 준다
    window.ipc.send('terminal resize', { uid: this.uid, cols: this.xterm.cols, rows: this.xterm.rows });
  }

  /** 키보드 입력이 바로 이 터미널로 가도록 포커스를 준다. */
  focus(): void {
    this.xterm?.focus();
  }

  /**
   * 상태바의 크기/커서 위치 영역을 갱신한다.
   * 활성 터미널이 아니면 무시한다(상태바는 활성 터미널 하나만 표시).
   */
  updateStatusbar(): void {
    if (!this.xterm || !this.item.active) return;

    const buffer = this.xterm.buffer.active;
    this.statusbarPartService?.updateTerminalStatus({
      cols: this.xterm.cols,
      rows: this.xterm.rows,
      col: buffer.cursorX + 1,
      row: buffer.cursorY + 1
    });
  }

  /**
   * 터미널 입력의 유일한 출구. 방송이 켜져 있으면 여기서 여러 터미널로 퍼진다.
   *
   * 붙여넣기(xterm.paste)도 결국 onData로 들어오므로 따로 처리할 게 없고,
   * 출력은 uid로 라우팅되므로(MainLayout의 'terminal data') 손댈 필요가 없다.
   */
  onData(data: string) {
    // console.log('onData() is called..., e =', data);
    const broadcastInputService: BroadcastInputService = getService(broadcastInputServiceId);
    const uids = broadcastInputService.targetsFor(this.uid);
    for (const uid of uids) {
      window.ipc.send('terminal write', { uid, data });
    }
  }

  /**
   * 방송 참여 여부를 화면에 반영한다.
   *
   * 배경 탭의 `.term`은 `display: none`이라 아이콘도 테두리도 안 보인다.
   * 그 경우 탭 마커가 "이 터미널이 입력을 받고 있다"는 유일한 신호이므로 같이 갱신한다.
   * 탭 element는 레이아웃 recreate 때 새로 만들어지므로 매번 DOM에서 찾는다.
   */
  updateBroadcastInputState(): void {
    const broadcastInputService: BroadcastInputService = getService(broadcastInputServiceId);

    const visible: boolean = broadcastInputService.visible;
    this.element.classList.toggle('broadcasting', visible);

    const on: boolean = broadcastInputService.has(this.uid);
    this.broadcastInputIcon.classList.toggle('on', on);
    this.broadcastInputIcon.title = on
      ? localize('term.broadcastInputOn', 'Broadcast input: on (click to remove)')
      : localize('term.broadcastInputOff', 'Broadcast input: off (click to add)');
  }

  /** `terminal.fontSize` 설정을 xterm 에 반영하고 크기를 다시 맞춘다. */
  async applyFontOptions(configurationService: ConfigurationService): Promise<void> {
    const [fontSize] = await Promise.all([
      configurationService.getValue<number>('terminal.fontSize'),
    ]);

    if (this.disposed || !this.xterm)
      return;

    this.xterm.options.fontSize = fontSize;
    // 글꼴이 바뀌면 셀 크기가 달라지므로 행/열 수를 다시 계산한다. (숨겨진 터미널은 fit()에서 걸러진다)
    this.fit();
  }

  fit() {
    if (!this.xterm || !this.element.isConnected || this.element.offsetParent === null)
      return;

    const { width, height } = this.element.getBoundingClientRect();
    if (width === 0 || height === 0)
      return;

    this.fitAddon.fit();
    // 크기가 같으면 onResize가 오지 않으므로(탭 전환 등) 스크롤바는 직접 다시 계산한다.
    this.scrollbar?.layout();
  }

  /**
   * xterm 의 입력용 textarea 를 현재 커서 위치로 옮긴다.
   *
   * xterm 은 커서가 움직일 때만 textarea 위치를 맞추고 resize 때는 맞추지 않는다.
   * 행 수가 줄면(분할 등) textarea 가 예전 커서 위치, 즉 터미널 영역 밖에 남는다.
   * 그 상태에서 IME 조합이 시작되면 Chromium 이 textarea 를 보이게 하려고 문서 전체(html)를 스크롤한다.
   */
  syncTextAreaToCursor(): void {
    const textarea = this.xterm?.textarea;
    const screen = this.xterm?.element?.querySelector<HTMLElement>('.xterm-screen');
    if (!this.xterm || !textarea || !screen || this.xterm.rows === 0 || this.xterm.cols === 0)
      return;

    const buffer = this.xterm.buffer.active;
    const cellHeight = screen.clientHeight / this.xterm.rows;
    const cellWidth = screen.clientWidth / this.xterm.cols;
    textarea.style.top = `${buffer.cursorY * cellHeight}px`;
    textarea.style.left = `${Math.min(buffer.cursorX, this.xterm.cols - 1) * cellWidth}px`;
  }

  setConnStatus(status: ConnStatus): void {
    this.item.connStatus = status;
    this.item.onConnStatusChange?.(status);
  }

  override dispose(): void {
    // if (this.offConnected) this.offConnected(); // window.ipc.off('terminal connected', this.onConnected);
    // if (this.offError) this.offError(); // window.ipc.off('terminal error', this.onError);
    // if (this.offClosed) this.offClosed(); // window.ipc.off('terminal closed', this.onClosed);
    if (this.item.active) this.statusbarPartService?.updateTerminalStatus(undefined);
    (getService(broadcastInputServiceId) as BroadcastInputService).remove(this.uid);
    // this.xterm.dispose();
    // this.resizeOverlay?.dispose();
    // this.scopedContextKeyService.dispose();
    delete terminals[this.uid];
    this.disposed = true;
    super.dispose();
  }
}