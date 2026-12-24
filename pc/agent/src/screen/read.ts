// 창의 요소와 그림에서 PC 를 떠나기 전에 가릴 것을 가린다(명세 10 §9).
import { SCREEN_LIMITS } from '@pickle/pc-protocol';
import { MASK } from '@pickle/computer/redact';
import { maskOutput } from '../files/mask.js';
import { CaptureRefused, type ScreenElement, type ScreenReader, type ScreenRect, type ScreenShot } from './driver.js';

/** 값을 싣지 않는 칸의 이름. */
const SECRET_FIELD = /비밀\s*번호|비번|암호|인증\s*(번호|코드)|보안\s*(코드|카드|번호)|카드\s*번호|password|passcode|\bpin\b|\bcvc\b|\bcvv\b|\botp\b|security code|card number/i;
/** 사용자가 적는 값이 드는 칸. 단추·메뉴의 이름은 가릴 까닭이 없다. */
const HOLDS_VALUE = new Set(['Edit', 'Document', 'ComboBox', 'Spinner', 'Custom']);

const hasArea = ([, , width, height]: ScreenRect): boolean => width > 0 && height > 0;

export interface Redacted {
  elements: ScreenElement[];
  /** 그림에서 칠할 곳. */
  masked: ScreenRect[];
  /** 칠해야 하는데 자리를 모르는 것이 있다. 그림을 보내지 않는다. */
  unmaskable: boolean;
}

export function redactElements(elements: ScreenElement[]): Redacted {
  const masked: ScreenRect[] = [];
  let unmaskable = false;
  const out = elements.map((element) => {
    const secretField = element.password || (HOLDS_VALUE.has(element.type) && SECRET_FIELD.test(`${element.name} ${element.automationId ?? ''}`));
    // 이름표 없는 Win32 글 칸은 적힌 글이 이름으로 온다. 비밀번호 칸의 이름·설명은 싣지 않고, 값을 되풀이한 이름은 가린다.
    const echoes = secretField && !!element.value && element.name.includes(element.value);
    const clean: ScreenElement = { ...element, name: element.password ? '' : echoes ? MASK : maskOutput(element.name) };
    if (element.password) delete clean.help;
    else if (element.help !== undefined) clean.help = maskOutput(element.help);
    if (element.value !== undefined) clean.value = secretField ? MASK : maskOutput(element.value);
    const hidden = secretField || clean.name !== element.name || clean.help !== element.help || clean.value !== element.value;
    if (hidden) {
      if (hasArea(element.rect)) masked.push(element.rect);
      // 빈 비밀 칸이 화면에 없으면 칠할 것도 없다.
      else if (element.value) unmaskable = true;
    }
    return clean;
  });
  return { elements: out, masked, unmaskable };
}

/** 가린 요소. */
export async function readWindow(screen: ScreenReader, window: number): Promise<ScreenElement[]> {
  return redactElements(await screen.tree(window)).elements;
}

/** 가린 그림. */
export async function captureWindow(screen: ScreenReader, window: number): Promise<ScreenShot> {
  const { masked, unmaskable } = redactElements(await screen.tree(window));
  if (unmaskable) throw new CaptureRefused('unmaskable');
  return screen.capture(window, masked);
}

const quote = (text: string): string => JSON.stringify(text);

/** 모델에 주는 요소 나무. 400개·20,000자까지. */
export function renderTree(elements: ScreenElement[]): string {
  const lines: string[] = [];
  let length = 0;
  for (const element of elements) {
    const flags = [element.password && '비밀번호', !element.enabled && '꺼짐', element.selected && '고름', element.focused && '초점', element.defaultButton && '기본 단추'].filter(Boolean);
    const line = [
      `${'  '.repeat(Math.min(element.depth, 12))}[${element.ref}] ${element.type}`,
      element.name && quote(element.name),
      element.value !== undefined && `값=${quote(element.value)}`,
      ...flags,
    ].filter(Boolean).join(' ');
    if (lines.length === SCREEN_LIMITS.elements || length + line.length > SCREEN_LIMITS.textChars) {
      lines.push(`(나머지 ${elements.length - lines.length}개는 뺐어요)`);
      break;
    }
    lines.push(line);
    length += line.length + 1;
  }
  return lines.join('\n');
}
