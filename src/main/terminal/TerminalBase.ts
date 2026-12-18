import EventEmitter from 'events';
// import { TerminalOptions } from '../Types';
import { CommonTerminalItem } from '../../common/Types';

export type TerminalBaseOptions = CommonTerminalItem;

/** 앱 환경에 UTF-8 locale이 없을 때 셸에 넘길 기본 LANG. 대부분의 리눅스/macOS에 설치돼 있다. */
const DEFAULT_UTF8_LANG = 'en_US.UTF-8';

function isUtf8Locale(locale: string | undefined): boolean {
  return !!locale && /utf-?8/i.test(locale);
}

/**
 * 셸에 넘길 UTF-8 LANG.
 * 앱 환경의 LANG이 UTF-8이면 그대로 쓰고, 아니면(Dock 실행처럼 LANG이 없으면) 기본값을 쓴다.
 * LANG이 없으면 셸이 C locale로 떠서 ls 등이 한글을 바이트마다 '?'로 바꿔 출력한다.
 */
export function resolveUtf8Lang(env: NodeJS.ProcessEnv = process.env): string {
  return isUtf8Locale(env.LANG) ? env.LANG! : DEFAULT_UTF8_LANG;
}

/**
 * 로컬 셸 환경. 실제로 적용되는 문자 locale(LC_ALL > LC_CTYPE > LANG)이 UTF-8이 아니면 LANG을 채운다.
 * (LC_ALL이 UTF-8이 아닌 값으로 지정돼 있으면 LANG보다 우선하므로 그 설정은 건드리지 않는다)
 */
export function withUtf8Locale(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (isUtf8Locale(env.LC_ALL || env.LC_CTYPE || env.LANG)) return env;
  return { ...env, LANG: resolveUtf8Lang(env) };
}

export abstract class TerminalBase extends EventEmitter {

  options: TerminalBaseOptions;

  constructor(options: TerminalBaseOptions) {
    super();
    this.options = options;
  }

  abstract start(): void;
  abstract destroy(): Promise<void>;
  abstract write(data: string);
  abstract resize(cols: number, rows: number): void;
}
