import assert from 'assert';
import { UserKeybindingEntry } from '../../common/service/UserKeybindingsService';
import { changeKeybinding, findConflicts, resetKeybinding } from './KeybindingsEditorModel';
import { KeybindingWeight, fromUserKeybindingEntries, toUserKeybindingItems } from './KeybindingsRegistry';

describe('#KeybindingsEditorModel', function () {

  /** dispatch 문자열에서 `mod`에 해당하는 수식 키 */
  const mod = process.platform === 'darwin' ? 'meta' : 'ctrl';

  const entries: UserKeybindingEntry[] = [
    { key: 'mod+f2', command: 'user.cmd', args: { x: 1 } },
    { key: 'mod+f9', command: '-other.cmd' },
  ];

  // UserKeybindingEntry[] -> ResolvedKeybindingItem[]
  const [userKeybinding] = fromUserKeybindingEntries(entries);

  // KeybindingRule[] -> ResolvedKeybindingItem[]
  const [defaultKeybinding] = toUserKeybindingItems([
    { id: 'default.cmd', weight: KeybindingWeight.Core, primary: 'mod+f1', when: 'listFocus', args: 'a' },
  ]).map(item => ({ ...item, isDefault: true }));

  it('changeKeybinding', function () {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => { });
    try {
      assert.deepStrictEqual(
        {
          // 기본 -> 제거 룰 + 새 키 (when/args 유지)
          changeDefault: changeKeybinding(entries, { command: 'default.cmd', keybinding: defaultKeybinding }, [`${mod}+alt+b`]),
          // 사용자 -> 그 항목의 key 만 교체
          changeUser: changeKeybinding(entries, { command: 'user.cmd', keybinding: userKeybinding }, [`${mod}+f3`]),
          // 키 없는 커맨드 -> 추가. multi-chord, '+' 키
          addMultiChord: changeKeybinding(entries, { command: 'new.cmd', keybinding: undefined }, [`${mod}+k`, `${mod}++`]),
          // 같은 키 -> 그대로
          sameKey: changeKeybinding(entries, { command: 'default.cmd', keybinding: defaultKeybinding }, [`${mod}+f1`]),
          // 화면과 entries 가 어긋남(인덱스가 다른 커맨드) -> 그대로
          stale: changeKeybinding(entries, { command: 'other.cmd', keybinding: userKeybinding }, [`${mod}+f3`]),
        },
        {
          changeDefault: [
            ...entries,
            { key: 'mod+f1', command: '-default.cmd', when: 'listFocus' },
            { key: 'mod+alt+b', command: 'default.cmd', when: 'listFocus', args: 'a' },
          ],
          changeUser: [
            { key: 'mod+f3', command: 'user.cmd', args: { x: 1 } },
            { key: 'mod+f9', command: '-other.cmd' },
          ],
          addMultiChord: [...entries, { key: 'mod+k mod++', command: 'new.cmd' }],
          sameKey: entries,
          stale: entries,
        }
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('resetKeybinding 은 그 커맨드의 추가/제거 항목을 모두 지운다', function () {
    const changed = changeKeybinding(entries, { command: 'default.cmd', keybinding: defaultKeybinding }, [`${mod}+alt+b`]);

    assert.deepStrictEqual(resetKeybinding(changed, 'default.cmd'), entries);
  });

  it('findConflicts 는 같은 키를 쓰는 다른 커맨드만 돌려준다', function () {
    const items = [
      { command: 'default.cmd', title: 'Default', keybinding: defaultKeybinding },
      { command: 'user.cmd', title: 'User', keybinding: userKeybinding },
      { command: 'none.cmd', title: 'None', keybinding: undefined },
    ];

    assert.deepStrictEqual(
      {
        other: findConflicts(items, [`${mod}+f1`], 'user.cmd').map(item => item.title),
        self: findConflicts(items, [`${mod}+f1`], 'default.cmd').map(item => item.title),
        free: findConflicts(items, [`${mod}+f5`], 'user.cmd').map(item => item.title),
      },
      { other: ['Default'], self: [], free: [] }
    );
  });
});
