import assert from 'assert';
import { Emitter } from '../../../common/base/event';
import { UserKeybindingEntry, UserKeybindingsService } from '../../../common/service/UserKeybindingsService';
import { keybindingServiceId, setService, userKeybindingsServiceId } from '../../Service';
import { KeybindingWeight, keybindingsRegistry } from '../../key/KeybindingsRegistry';
import { CommandService } from '../../service/CommandService';
import { ContextKeyService } from '../../service/ContextKeyService';
import { KeybindingService } from '../../service/KeybindingService';
import { Shortcuts } from './Shortcuts';

// util/dom 이 렌더러 진입점(index.ts)에서 mainWindow 를 가져오는데, 진입점을 그대로 불러오면 앱 부팅 코드가 돈다.
// 열 폭 조절(Sash)이 쓰는 값도 넣어 둔다: 저장된 열 폭(없으면 CSS 기본 폭), 플랫폼.
jest.mock('../../index', () => ({
  mainWindow: window,
  renderer: { layoutState: {}, process: { platform: process.platform } },
}));

describe('#Shortcuts', function () {

  const modifier = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };

  let shortcuts: Shortcuts;
  let keybindingService: KeybindingService;
  let saved: UserKeybindingEntry[][];
  let invoked: number;

  /** main 대신 메모리에 저장하고, 저장하면 실제 앱처럼 변경 알림 -> setUserKeybindings 로 이어준다. */
  class FakeUserKeybindingsService implements UserKeybindingsService {
    private readonly emitter = new Emitter<void>();
    readonly onDidChange = this.emitter.event;
    entries: UserKeybindingEntry[] = [];
    async getKeybindings() { return this.entries; }
    async setKeybindings(entries: readonly UserKeybindingEntry[]) {
      this.entries = [...entries];
      saved.push(this.entries);
      keybindingService.setUserKeybindings(this.entries);
    }
  }

  /** jsdom 에는 ResizeObserver 가 없다. 테스트는 sash 위치와 관계없으므로 아무것도 하지 않는다 */
  class FakeResizeObserver implements ResizeObserver {
    observe() { }
    unobserve() { }
    disconnect() { }
  }

  beforeAll(function () {
    keybindingsRegistry.registerCommandAndKeybindingRule({
      id: 'test.shortcuts.cmd', weight: KeybindingWeight.Core, primary: 'mod+f1', title: () => 'Shortcuts Test Command',
      handler: () => { invoked++; },
    });
  });

  beforeEach(function () {
    saved = [];
    invoked = 0;
    keybindingService = new KeybindingService(new ContextKeyService(), new CommandService());
    setService(keybindingServiceId, keybindingService);
    setService(userKeybindingsServiceId, new FakeUserKeybindingsService());
    shortcuts = new Shortcuts(document.body, { uid: 'shortcuts', kind: 'shortcuts', selected: true }, FakeResizeObserver);
    document.body.appendChild(shortcuts.create());
  });

  afterEach(function () {
    shortcuts.dispose();
    shortcuts.element.remove();
  });

  const rowOf = (command: string) => [...shortcuts.element.querySelectorAll<HTMLElement>('.row')]
    .find(row => row.querySelector('.title')?.getAttribute('title') === command)!;
  const recorder = () => shortcuts.element.querySelector<HTMLInputElement>('.keybinding-recorder');
  const press = (target: EventTarget, code: string, init: KeyboardEventInit = modifier) => {
    const e = new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };
  const flush = () => new Promise(resolve => setTimeout(resolve));
  const rowState = (command: string) => {
    const row = rowOf(command);
    return {
      keybinding: row.querySelector('.keybinding-label')!.textContent,
      source: row.querySelector('.source')!.textContent,
      modified: row.classList.contains('modified'),
    };
  };

  it('녹화한 키로 기본 단축키를 바꾸고, 되돌리면 원래대로 돌아온다', async function () {
    const before = rowState('test.shortcuts.cmd');

    rowOf('test.shortcuts.cmd').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = recorder()!;
    const appKeyWhileRecording = press(input, 'F1'); // 앱 단축키(mod+f1)지만 커맨드로 가지 않고 녹화된다
    press(input, 'KeyB');                            // 두 번째 chord
    press(input, 'Enter', {});
    await flush();
    const changed = rowState('test.shortcuts.cmd');
    const savedAfterChange = saved.at(-1);

    (rowOf('test.shortcuts.cmd').querySelector('.row-reset') as HTMLElement).click();
    await flush();

    assert.deepStrictEqual(
      {
        before,
        invokedWhileRecording: invoked,
        recordedValueDefaultPrevented: appKeyWhileRecording.defaultPrevented,
        savedAfterChange,
        changed,
        recorderClosed: recorder() === null,
        afterReset: rowState('test.shortcuts.cmd'),
        savedAfterReset: saved.at(-1),
      },
      {
        before: { keybinding: rowState('test.shortcuts.cmd').keybinding, source: 'Default', modified: false },
        invokedWhileRecording: 0,
        recordedValueDefaultPrevented: true,
        savedAfterChange: [
          { key: 'mod+f1', command: '-test.shortcuts.cmd' },
          { key: 'mod+f1 mod+b', command: 'test.shortcuts.cmd' },
        ],
        changed: { keybinding: changed.keybinding, source: 'User', modified: true },
        recorderClosed: true,
        afterReset: before,
        savedAfterReset: [],
      }
    );
  });

  it('Esc, blur, 탭 닫기 어느 경우든 녹화가 끝나면 앱 단축키가 다시 동작한다', async function () {
    const startRecording = () => rowOf('test.shortcuts.cmd').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const appKeyWorks = () => {
      const before = invoked;
      keybindingService.dispatchEvent(new KeyboardEvent('keydown', { code: 'F1', ...modifier }));
      return invoked - before === 1;
    };
    await flush();

    startRecording();
    press(recorder()!, 'Escape', {});
    const afterEscape = { closed: recorder() === null, appKeyWorks: appKeyWorks() };

    startRecording();
    recorder()!.dispatchEvent(new FocusEvent('blur'));
    const afterBlur = { closed: recorder() === null, appKeyWorks: appKeyWorks() };

    startRecording();
    shortcuts.dispose();
    const afterDispose = { closed: recorder() === null, appKeyWorks: appKeyWorks() };
    await flush();

    assert.deepStrictEqual(
      { afterEscape, afterBlur, afterDispose, saved },
      {
        afterEscape: { closed: true, appKeyWorks: true },
        afterBlur: { closed: true, appKeyWorks: true },
        afterDispose: { closed: true, appKeyWorks: true },
        saved: [],
      }
    );
  });
});
