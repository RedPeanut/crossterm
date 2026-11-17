import { isLinux, isMacintosh, isWindows } from '../../common/base/platform';
// import { commandsRegistry } from '../globals';
import { CommandHandler, commandsRegistry } from './CommandsRegistry';
// import { CommandHandler } from './CommandService';
import { IContextKeyExpr, NSContextKeyExpr } from './ContextKey';
import { parseKeybinding } from './Keybinding';
import { UserKeybindingEntry } from '../../common/service/UserKeybindingsService';

/**
 * VSCode의 `vs/platform/keybinding/common/keybindingsRegistry.ts`를 최소 형태로 옮긴 것.
 * 기본 키바인딩을 전역 레지스트리에 모아두고, resolver가 이걸 받아 룩업 테이블을 만든다.
 */

/** 같은 키에 여러 룰이 걸렸을 때의 우선순위. 숫자가 크면 나중에(=더 우선하여) 적용된다. */
export const enum KeybindingWeight {
  Core = 0,
  Contrib = 200,
  ExternalExtension = 400,
  UserSetting = 1000,
}

export interface KeybindingRule {
  readonly id: string;
  readonly weight: number;
  /** 예: `'mod+shift+p'`, `'ctrl+k ctrl+s'` */
  readonly primary?: string;
  readonly secondary?: string[];
  /** 플랫폼 오버라이드. `null`을 주면 해당 플랫폼에서는 바인딩하지 않는다. */
  readonly mac?: string | null;
  readonly win?: string | null;
  readonly linux?: string | null;
  readonly when?: IContextKeyExpr | string;
  readonly args?: unknown;
  /** 커맨드 표시 이름. `registerCommandAndKeybindingRule`에서만 쓰인다. (Command.title 참고) */
  readonly title?: () => string;
}

/** resolver가 다루는 최종 형태. chords는 dispatch 문자열 배열. */
export interface ResolvedKeybindingItem {
  readonly chords: readonly string[];
  readonly command: string;
  readonly commandArgs: unknown;
  readonly when: IContextKeyExpr | undefined;

  readonly weight: number;
  readonly order: number;
  readonly isDefault: boolean;
  /** UI 표시용 라벨. 예: `⇧⌘P` */
  readonly label: string;
}

class KeybindingsRegistryImpl {
  private readonly _items: ResolvedKeybindingItem[] = [];
  private _order = 0;

  registerKeybindingRule(rule: KeybindingRule): void {
    for (const keybinding of resolvePlatformKeybindings(rule)) {
      const item = toResolvedItem(rule, keybinding, /* isDefault */ true, ++this._order);
      if (item) {
        this._items.push(item);
      }
    }
  }

  /** 커맨드 등록 + 키바인딩 등록을 한 번에. contrib 파일에서 가장 많이 쓰는 형태. */
  registerCommandAndKeybindingRule(rule: KeybindingRule & { handler: CommandHandler }): void {
    commandsRegistry.registerCommand(rule.id, rule.handler, rule.title);
    this.registerKeybindingRule(rule);
  }

  /** weight -> 등록 순서로 오름차순 정렬. resolver는 뒤에 있는 항목을 먼저 본다. */
  getDefaultKeybindings(): ResolvedKeybindingItem[] {
    return this._items.slice().sort((a, b) => a.weight !== b.weight ? a.weight - b.weight : a.order - b.order);
  }
}

export const keybindingsRegistry = new KeybindingsRegistryImpl();

/**
 * keybindings.json 항목을 resolver 입력으로 변환한다. 순서는 파일 순서를 따른다(뒤에 있을수록 우선).
 *
 *  - `order`는 항상 `entries` 인덱스 + 1 이다. 편집 모델이 화면의 한 줄에서 원본 항목을 찾을 때 이 값을 쓴다.
 *  - 키를 파싱할 수 없는 항목은 경고를 남기고 건너뛴다.
 *  - 키 없는 제거 룰(`{ command: '-x' }`)은 chords 가 빈 항목이 된다. resolver 가 이를 "x 의 기본 키바인딩 모두 제거"로 처리한다.
 */
export function fromUserKeybindingEntries(entries: readonly UserKeybindingEntry[]): ResolvedKeybindingItem[] {
  const items: ResolvedKeybindingItem[] = [];
  entries.forEach((entry, index) => {
    const order = index + 1;
    const rule: KeybindingRule = { id: entry.command, weight: KeybindingWeight.UserSetting, when: entry.when, args: entry.args };
    if (entry.key?.trim()) {
      const item = toResolvedItem(rule, entry.key, /* isDefault */ false, order);
      if (item) {
        items.push(item);
      }
    } else if (entry.command.startsWith('-')) {
      items.push({
        chords: [],
        command: entry.command,
        commandArgs: entry.args,
        when: NSContextKeyExpr.deserialize(entry.when),
        weight: KeybindingWeight.UserSetting,
        order,
        isDefault: false,
        label: '',
      });
    }
  });
  return items;
}

/**
 * `KeybindingRule` 형태의 룰을 사용자 키바인딩(isDefault=false)으로 변환한다.
 * 테스트에서 레지스트리를 거치지 않고 resolver 입력을 만들 때 쓴다. 실제 keybindings.json 은 `fromUserKeybindingEntries`.
 */
export function toUserKeybindingItems(rules: KeybindingRule[]): ResolvedKeybindingItem[] {
  const items: ResolvedKeybindingItem[] = [];
  let order = 0;
  for (const rule of rules) {
    for (const keybinding of resolvePlatformKeybindings(rule)) {
      const item = toResolvedItem({ ...rule, weight: KeybindingWeight.UserSetting }, keybinding, /* isDefault */ false, ++order);
      if (item) {
        items.push(item);
      }
    }
  }
  return items;
}

function resolvePlatformKeybindings(rule: KeybindingRule): string[] {
  const platformOverride = isMacintosh ? rule.mac : (isWindows ? rule.win : (isLinux ? rule.linux : undefined));
  if (platformOverride === null) {
    return []; // 이 플랫폼에서는 바인딩 없음
  }
  const primary = platformOverride ?? rule.primary;
  return [primary, ...(rule.secondary ?? [])].filter((k): k is string => !!k);
}

function toResolvedItem(rule: KeybindingRule, rawKeybinding: string, isDefault: boolean, order: number): ResolvedKeybindingItem | undefined {
  const keybinding = parseKeybinding(rawKeybinding);
  const chords = keybinding?.getDispatchChords();
  if (!keybinding || !chords) {
    console.warn(`[keybinding] cannot parse "${rawKeybinding}" for command "${rule.id}"`);
    return undefined;
  }
  return {
    chords,
    command: rule.id,
    commandArgs: rule.args,
    when: typeof rule.when === 'string' ? NSContextKeyExpr.deserialize(rule.when) : rule.when,
    weight: rule.weight,
    order,
    isDefault,
    label: keybinding.getLabel(),
  };
}
