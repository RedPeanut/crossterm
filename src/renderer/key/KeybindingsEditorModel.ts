import { isMacintosh } from '../../common/base/platform';
import { UserKeybindingEntry } from '../../common/service/UserKeybindingsService';
import { ResolvedKeybindingItem } from './KeybindingsRegistry';

/**
 * 단축키 편집창의 동작을 keybindings.json 내용(`UserKeybindingEntry[]`)의 변경으로 바꾸는 순수 함수 모음.
 * (VSCode의 `vs/workbench/services/keybinding/common/keybindingEditing.ts`를 최소 형태로 옮긴 것)
 *
 * 입력 배열은 고치지 않고 새 배열을 돌려준다. 저장은 호출하는 쪽이 `userKeybindingsService.setKeybindings()`로 한다.
 * `entries`는 `keybindingService.getUserKeybindingEntries()`여야 한다. 사용자 키바인딩의 `order - 1`이 그 인덱스다.
 */

/** 편집창 한 줄 중 편집 모델이 쓰는 부분. (KeybindingService 의 KeybindingListItem) */
export interface KeybindingTarget {
  readonly command: string;
  readonly keybinding: ResolvedKeybindingItem | undefined;
}

/**
 * `target`의 키를 `chords`(dispatch 문자열 배열, 예: `['meta+k', 'meta+s']`)로 바꾼다.
 *
 *  - 기본 키바인딩: 기존 키를 지우는 `-command` 룰과 새 키를 추가한다. 둘 다 when/args를 그대로 이어받는다.
 *  - 사용자 키바인딩: 그 항목의 key만 바꾼다.
 *  - 키바인딩이 없는 커맨드: 새 키를 추가한다.
 *
 * 키가 그대로면 바꾸지 않는다.
 */
export function changeKeybinding(entries: readonly UserKeybindingEntry[], target: KeybindingTarget, chords: readonly string[]): UserKeybindingEntry[] {
  const { command, keybinding } = target;
  const key = toUserKey(chords);

  if (!keybinding) {
    return [...entries, { key, command }];
  }
  if (sameChords(keybinding.chords, chords)) {
    return [...entries];
  }

  const when = keybinding.when?.serialize();
  const optional = {
    ...(when !== undefined ? { when } : {}),
    ...(keybinding.commandArgs !== undefined ? { args: keybinding.commandArgs } : {}),
  };

  if (keybinding.isDefault) {
    return [
      ...entries,
      { key: toUserKey(keybinding.chords), command: `-${command}`, ...(when !== undefined ? { when } : {}) },
      { key, command, ...optional },
    ];
  }

  const index = keybinding.order - 1;
  const entry = entries[index];
  if (entry?.command !== command) {
    // 화면이 보던 내용과 entries 가 어긋났다. 엉뚱한 항목을 고치지 않도록 그대로 둔다.
    console.warn(`[keybindings] cannot find user keybinding #${keybinding.order} for "${command}"`);
    return [...entries];
  }
  return entries.map((e, i) => i === index ? { ...e, key } : e);
}

/** `command`의 사용자 설정(추가한 키, 기본 키 제거)을 모두 지워 기본값으로 되돌린다. */
export function resetKeybinding(entries: readonly UserKeybindingEntry[], command: string): UserKeybindingEntry[] {
  return entries.filter(entry => entry.command !== command && entry.command !== `-${command}`);
}

/**
 * `chords`를 이미 쓰고 있는 다른 커맨드의 줄. when 은 따지지 않는다(표시용).
 * `command` 자신의 줄은 충돌로 치지 않는다.
 */
export function findConflicts<T extends KeybindingTarget>(items: readonly T[], chords: readonly string[], command: string): T[] {
  return items.filter(item => item.command !== command && !!item.keybinding && sameChords(item.keybinding.chords, chords));
}

function sameChords(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((chord, i) => chord === b[i]);
}

/** 플랫폼 기본 수식 키(mac `meta`, 그 외 `ctrl`). keybindings.json 에는 `mod`로 써서 다른 OS로 옮겨도 같은 의미가 되게 한다. */
const PLATFORM_MOD = isMacintosh ? 'meta' : 'ctrl';

/** dispatch 문자열 배열 -> keybindings.json 의 key 문자열. 예: `['meta+k', 'meta+s']` -> `'mod+k mod+s'` (mac) */
function toUserKey(chords: readonly string[]): string {
  return chords.map(chord => {
    // dispatch 문자열은 항상 `ctrl+shift+alt+meta+key` 순서다. 키 이름 자체가 '+'일 수 있어 split 대신 정규식을 쓴다.
    const match = /^(?<modifiers>(?:(?:ctrl|shift|alt|meta)\+)*)(?<keyName>.+)$/.exec(chord);
    if (!match?.groups) {
      return chord;
    }
    const { modifiers, keyName } = match.groups;
    const mapped = modifiers.split('+').filter(Boolean).map(modifier => modifier === PLATFORM_MOD ? 'mod' : modifier);
    return [...mapped, keyName].join('+');
  }).join(' ');
}
