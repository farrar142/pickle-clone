// 보내기·결제·지우기 직전의 판정(명세 10 §7). PC 가 본 요소만 보는 순수 함수다.
import type { AskReason, ScreenEffect, ScreenKey, ScreenTypeMode } from '@pickle/pc-protocol';
import type { ScreenElement, ScreenWindow } from '../screen/driver.js';
import { MULTILINE_EDITORS } from '../screen/forbidden.js';
import { hasExecutableExtension, isExecutablePath } from './rules.js';

export type ScreenAct =
  | { do: 'press'; ref: string; effect: ScreenEffect }
  | { do: 'type'; ref: string; text: string; mode: ScreenTypeMode; effect: ScreenEffect }
  | { do: 'key'; key: ScreenKey; effect: ScreenEffect }
  /** `x`·`y` 는 화면 좌표, `capture` 는 그 좌표를 고른 그림의 번호. */
  | { do: 'click'; x: number; y: number; count: 1 | 2; capture: number; effect: ScreenEffect };

const WORDS: ReadonlyArray<[AskReason, RegExp]> = [
  ['send', /보내기|전송|게시|올리기|\b(send|post|publish|upload|submit|share)\b/i],
  ['pay', /결제|구매|주문|예약|신청|송금|이체|충전|후원|구독|납부|입금|支払|決済|注文|購入|予約|申し?込|送金|振込|寄付|\b(pay|payment|buy|purchase|order|checkout|book|reserve|subscribe|transfer|donate|deposit|top ?up)\b/i],
  ['delete', /삭제|지우기|제거|비우기|탈퇴|\b(delete|remove|erase|empty|discard|unsubscribe)\b/i],
];
/** 이름만으로는 무엇을 확인하는지 모르는 단추. */
const AGREE = /^\s*(확인|예|ok|yes)\s*(\(\w\))?\s*$/i;
const TEXT_TYPES = ['Edit', 'Document', 'ComboBox'];
const OVERWRITE = /바꾸시겠|덮어쓰|\b(replace|overwrite)\b/i;
const SAVE = /저장|\bsave\b/i;

const wordReasons = (text: string): AskReason[] => WORDS.filter(([, words]) => words.test(text)).map(([reason]) => reason);
/** `btnSend`·`send_button` 의 낱말을 나눈다. */
const split = (id: string): string => id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.-]/g, ' ');

/** `index` 의 위 요소들. 가까운 것부터. 요소는 나무를 위에서 아래로 편 순서다. */
export function ancestors(elements: readonly ScreenElement[], index: number): ScreenElement[] {
  const out: ScreenElement[] = [];
  let depth = elements[index]?.depth ?? 0;
  for (let i = index - 1; i >= 0; i--) {
    const element = elements[i]!;
    if (element.depth < depth) {
      out.push(element);
      depth = element.depth;
    }
  }
  return out;
}

/** 누를 수 있는 가장 가까운 요소. 없으면 그 요소. */
export function pressTarget(elements: readonly ScreenElement[], ref: string): ScreenElement | undefined {
  const index = elements.findIndex((e) => e.ref === ref);
  if (index < 0) return undefined;
  return [elements[index]!, ...ancestors(elements, index)].find((e) => e.pressable) ?? elements[index];
}

function namedReasons(target: ScreenElement, elements: readonly ScreenElement[]): AskReason[] {
  const own = wordReasons(`${target.name}\n${target.help ?? ''}\n${split(target.automationId ?? '')}`);
  if (AGREE.test(target.name)) {
    const said = elements.filter((e) => !e.pressable).map((e) => `${e.name}\n${e.value ?? ''}`).join('\n');
    own.push(...wordReasons(said));
    if (OVERWRITE.test(said)) own.push('overwrite');
  }
  if (target.type === 'Hyperlink') own.push('link');
  if (hasExecutableExtension(target.name)) own.push('executable');
  return own;
}

/** 점 아래의 가장 깊은 요소. 깊이가 같으면 작은 것. */
export function elementAt(elements: readonly ScreenElement[], x: number, y: number): ScreenElement | undefined {
  const area = ({ rect }: ScreenElement): number => rect[2] * rect[3];
  return elements
    .filter(({ rect: [left, top, width, height] }) => x >= left && y >= top && x < left + width && y < top + height)
    .sort((a, b) => b.depth - a.depth || area(a) - area(b))[0];
}

/** 이 동작이 누르는 자리. 카드에 보이고, 실행 직전에 견준다. */
export function actTarget(act: ScreenAct, elements: readonly ScreenElement[]): ScreenElement | undefined {
  if (act.do === 'press') return pressTarget(elements, act.ref);
  if (act.do === 'type') return elements.find((e) => e.ref === act.ref);
  if (act.do === 'click') {
    const under = elementAt(elements, act.x, act.y);
    return under && pressTarget(elements, under.ref);
  }
  const focused = elements.find((e) => e.focused);
  if (act.key === 'Enter' && focused && !TEXT_TYPES.includes(focused.type)) return elements.find((e) => e.defaultButton) ?? focused;
  return focused;
}

function keyReasons(key: ScreenKey, window: ScreenWindow, elements: readonly ScreenElement[]): AskReason[] {
  const focused = elements.find((e) => e.focused);
  const inText = !!focused && TEXT_TYPES.includes(focused.type);
  if (key === 'Delete' || key === 'Backspace') return inText ? [] : ['delete'];
  if (key !== 'Enter' && key !== 'Ctrl+Enter' && key !== 'Alt+S') return [];
  const named = focused ? namedReasons(focused, elements) : [];
  if (key === 'Alt+S') return [...named, 'send'];
  // 초점을 모르면 Enter 가 어디에 닿는지 모른다.
  if (!focused) return [...elements.filter((e) => e.defaultButton).flatMap((e) => namedReasons(e, elements)), 'send'];
  if (inText) {
    const newline = key === 'Enter' && MULTILINE_EDITORS.includes(window.program.processName.toLowerCase().replace(/\.exe$/, ''));
    return newline ? named : [...named, 'send'];
  }
  const fallback = elements.find((e) => e.defaultButton);
  return fallback ? [...named, ...namedReasons(fallback, elements)] : [...named, 'send'];
}

/** 창 제목에 실행·설정 파일 이름이 있는가(명세 10 §4). 그런 창의 저장은 묻는다. */
const editsExecutable = (title: string): boolean =>
  title.split(/[\s\\/:*?"<>|()[\]]+/).some((word) => hasExecutableExtension(word) || (!!word && isExecutablePath(word, 'C:\\-')));

function saves(act: ScreenAct, elements: readonly ScreenElement[]): boolean {
  if (act.do === 'key') return act.key === 'Ctrl+S' || (act.key === 'Enter' && SAVE.test(actTarget(act, elements)?.name ?? ''));
  return act.do !== 'type' && SAVE.test(actTarget(act, elements)?.name ?? '');
}

/** 걸린 까닭. 비었으면 묻지 않는다. `typed` 는 1시간 안에 그 프로그램에 글을 적었는가. */
export function actReasons(act: ScreenAct, window: ScreenWindow, elements: readonly ScreenElement[], typed: boolean): AskReason[] {
  const reasons: AskReason[] = act.effect === 'none' ? [] : [act.effect];
  if (act.do === 'press') {
    const target = pressTarget(elements, act.ref);
    if (target) {
      reasons.push(...namedReasons(target, elements));
      if (typed && !target.name.trim()) reasons.push('unnamed');
    }
  } else if (act.do === 'click') {
    const target = actTarget(act, elements);
    if (target) reasons.push(...namedReasons(target, elements));
    // 누를 수 없는 판의 이름은 그 점이 무엇인지 말해 주지 않는다.
    if (typed && !(target?.pressable && target.name.trim())) reasons.push('unnamed');
  } else if (act.do === 'type') {
    const box = elements.find((e) => e.ref === act.ref);
    if (box && (act.mode === 'replace' ? !!box.value : !!box.selectedText)) reasons.push('overwrite');
  } else {
    reasons.push(...keyReasons(act.key, window, elements));
  }
  if (saves(act, elements) && editsExecutable(window.title)) reasons.push('executable');
  return [...new Set(reasons)];
}
