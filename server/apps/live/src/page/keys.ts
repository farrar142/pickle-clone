// X11 keysym. live 는 여기의 허용 목록만 컨테이너로 보낸다.

export const KEY = {
  backspace: 0xff08,
  tab: 0xff09,
  enter: 0xff0d,
  escape: 0xff1b,
  home: 0xff50,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  end: 0xff57,
  shiftLeft: 0xffe1,
  shiftRight: 0xffe2,
  delete: 0xffff,
} as const;

const SPECIAL = new Set<number>(Object.values(KEY));
/** 유니코드 keysym = 0x01000000 + 코드 포인트(Latin-1 은 코드 포인트 그대로). */
const UNICODE = 0x01000000;

/** 글자(제어 문자·짝 없는 서로게이트 제외)와 위의 편집 키만. Ctrl·Alt·Super·F 키는 없다. */
export function allowedKeysym(k: number): boolean {
  if (!Number.isInteger(k)) return false;
  if ((k >= 0x20 && k <= 0x7e) || (k >= 0xa0 && k <= 0xff)) return true;
  if (SPECIAL.has(k)) return true;
  const cp = k - UNICODE;
  return cp >= 0x100 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
}

/** 글자 하나의 keysym. 보낼 수 없는 글자는 `null`. */
export function keysymFor(char: string): number | null {
  if (char === '\n') return KEY.enter;
  if (char === '\t') return KEY.tab;
  const cp = char.codePointAt(0)!;
  const k = cp < 0x100 ? cp : UNICODE + cp;
  return allowedKeysym(k) && !SPECIAL.has(k) ? k : null;
}

/** `KeyboardEvent.key` 중 textarea 의 글로 오지 않는 키. */
export const NAMED_KEYS: Readonly<Record<string, number>> = {
  Enter: KEY.enter,
  Tab: KEY.tab,
  Escape: KEY.escape,
  Home: KEY.home,
  End: KEY.end,
  ArrowLeft: KEY.left,
  ArrowUp: KEY.up,
  ArrowRight: KEY.right,
  ArrowDown: KEY.down,
  Delete: KEY.delete,
};
