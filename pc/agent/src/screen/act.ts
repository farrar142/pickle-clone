// 승인이 필요한 동작 하나를 잡아 두고, 실행 직전에 물을 때와 같은지 다시 본다(명세 10 §7).
// 승인 한 번은 동작 한 번이다.
import { canonicalJson, type ScreenActCard } from '@pickle/pc-protocol';
import { actTarget, ancestors, type ScreenAct } from '../policy/screenAct.js';
import { identityOf } from '../policy/screen.js';
import { InputRefused, type PressResult, type ScreenInput, type ScreenReader, type ScreenElement, type ScreenRect, type ScreenWindow, type TypeResult } from './driver.js';
import { redactElements } from './read.js';

const TEXT_TYPES = ['Edit', 'Document', 'ComboBox'];

export interface HeldAct {
  act: ScreenAct;
  window: number;
  /** 가린 값으로 만든 카드. 그림(`preview`)은 보내는 쪽이 붙인다. */
  card: ScreenActCard;
  /** 그림에 표시할 곳(화면 좌표). */
  mark?: ScreenRect;
  /** 기다리는 사이 사용자가 입력했다. */
  touched(): void;
  /** 한 번만, 손대지 않았고 화면이 같을 때만 참. */
  take(state: string): boolean;
}

/** 물을 때와 같아야 하는 것. 가리기 전의 값으로 견준다. PC 밖으로 나가지 않는다. */
function stateOf(act: ScreenAct, window: ScreenWindow, elements: readonly ScreenElement[]): string {
  const target = actTarget(act, elements);
  const above = target ? ancestors(elements, elements.indexOf(target)).map((e) => e.name) : [];
  return canonicalJson([
    window.processId,
    window.processStartedAt,
    window.title,
    identityOf(window.program),
    target ? [target.type, target.name, target.rect, above] : null,
    elements.filter((e) => TEXT_TYPES.includes(e.type)).map((e) => [e.name, e.value ?? '']),
    elements.filter((e) => e.selected).map((e) => e.name),
  ]);
}

async function look(screen: ScreenReader & ScreenInput, id: number): Promise<{ window: ScreenWindow; elements: ScreenElement[] } | null> {
  const window = (await screen.windows()).find((w) => w.id === id);
  return window ? { window, elements: await screen.tree(id) } : null;
}

export async function holdAct(screen: ScreenReader & ScreenInput, id: number, act: ScreenAct, appId: string): Promise<HeldAct> {
  const seen = await look(screen, id);
  if (!seen) throw new InputRefused('stale');
  const { window, elements } = seen;
  const shown = redactElements(elements).elements;
  const target = actTarget(act, shown);
  // 이름 없는 점은 둘레를 표시한다.
  const mark: ScreenRect | undefined = act.do === 'click' && !(target?.pressable && target.name.trim()) ? [act.x - 12, act.y - 12, 24, 24] : target?.rect;
  const asked = stateOf(act, window, elements);
  let open = true;
  return {
    act,
    window: id,
    card: {
      kind: 'screen-act',
      appId,
      program: window.program.name,
      windowTitle: window.title,
      target: target?.name ?? '',
      fields: shown.filter((e) => TEXT_TYPES.includes(e.type) && (e.value || e.password)).map((e) => ({ name: e.name, value: e.value ?? '' })),
      selected: shown.filter((e) => e.selected).map((e) => e.name),
      typed: act.do === 'type' ? act.text : '',
    },
    ...(mark && { mark }),
    touched: () => void (open = false),
    take: (state) => {
      const ok = open && state === asked;
      open = false;
      return ok;
    },
  };
}

export type Performed =
  | { kind: 'done'; result: PressResult | TypeResult | undefined }
  /** 물을 때와 다르다. 하지 않았으니 다시 묻는다. */
  | { kind: 'changed' }
  /** 보는 사이에 PC 에서 껐다. */
  | { kind: 'off' };

export async function performAct(screen: ScreenReader & ScreenInput, held: HeldAct, on: () => boolean = () => true): Promise<Performed> {
  const seen = await look(screen, held.window);
  if (!held.take(seen ? stateOf(held.act, seen.window, seen.elements) : '')) return { kind: 'changed' };
  if (!on()) return { kind: 'off' };
  const { act, window } = held;
  if (act.do === 'press') return { kind: 'done', result: await screen.press(window, act.ref) };
  if (act.do === 'type') return { kind: 'done', result: await screen.type(window, act.ref, act.text, act.mode) };
  if (act.do === 'click') await screen.click(window, act, act.count);
  else await screen.key(window, act.key);
  return { kind: 'done', result: undefined };
}
