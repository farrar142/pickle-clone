// 무엇이 바뀌었는지(명세 11 §9). 뽑은 값의 비교는 코드가 한다. 순수 함수만 둔다.
import type { WebTrigger } from '@pickle/protocol';

export type Found =
  | { watch: 'price'; price: number; currency: string }
  | { watch: 'stock'; inStock: boolean }
  /** `whole` 이면 `value` 는 페이지 글 전체의 해시다. */
  | { watch: 'text'; value: string; whole?: true }
  | { watch: 'items'; items: string[] };

/** 앞 값. `watch_state` 에 그대로 적는다. */
export interface Memory {
  /** `price` 는 기준값(처음 본 값), `text` 는 앞 값. */
  base?: Found;
  /** `price` 만: 바로 앞에 본 값. 크게 떨어졌는지는 이것과 견준다. */
  last?: number;
  /** 앞에 볼 때 조건이 맞았다. 벗어났다가 다시 맞아야 또 알린다. */
  met?: boolean;
  /** `items` 만: 본 적 있는 제목. */
  seen?: string[];
  /** 한 번 더 받아 확인하는 중인 값. */
  pending?: Found;
}

export type Change =
  | { watch: 'price'; price: number; currency: string; from?: number }
  | { watch: 'stock' }
  | { watch: 'text'; value: string; whole?: true }
  | { watch: 'items'; items: string[] };

export type Judged =
  | { kind: 'done'; memory: Memory; change?: Change }
  /** 1분 뒤 한 번 더 받는다. */
  | { kind: 'confirm'; memory: Memory }
  /** 통화가 다르다: 실패로 센다. */
  | { kind: 'mismatch' };

/** 이 비율 넘게 떨어진 값은 한 번 더 받아 확인한다. */
const BIG_DROP = 0.7;
const SEEN_MAX = 100;

export const sameText = (a: string, b: string): boolean => a.normalize('NFKC').replace(/\s+/g, ' ').trim() === b.normalize('NFKC').replace(/\s+/g, ' ').trim();

const has = (list: readonly string[], title: string) => list.some((t) => sameText(t, title));

/** `memory` 가 없으면 첫 확인이다. 첫 확인에서도 `below`·`stock` 은 지금 조건이 맞으면 알린다(§6). */
export function judge(trigger: Pick<WebTrigger, 'watch' | 'below' | 'above' | 'dropOnly'>, memory: Memory | undefined, found: Found): Judged {
  const { pending, ...prev } = memory ?? {};
  const first = !prev.base && !prev.seen;
  switch (found.watch) {
    case 'price': {
      const base = prev.base?.watch === 'price' ? prev.base : undefined;
      const bounded = trigger.below !== undefined || trigger.above !== undefined;
      if (base ? base.currency !== found.currency : bounded && found.currency !== 'KRW') return { kind: 'mismatch' };
      if (pending && !(pending.watch === 'price' && pending.price === found.price && pending.currency === found.currency)) return { kind: 'done', memory: prev };
      if (!pending && prev.last !== undefined && found.price < prev.last * (1 - BIG_DROP)) return { kind: 'confirm', memory: { ...prev, pending: found } };
      // 금액도 방향도 없으면 「바뀌면」: 앞에 본 값과 다르면 알린다. 알릴 때마다 last 가 따라가 알린 값이 다음 기준이 된다.
      if (!bounded && !trigger.dropOnly) {
        const from = prev.last;
        const change = from !== undefined && from !== found.price ? { watch: 'price' as const, price: found.price, currency: found.currency, from } : undefined;
        return { kind: 'done', memory: { base: base ?? found, last: found.price }, ...(change ? { change } : {}) };
      }
      const met = trigger.below !== undefined ? found.price < trigger.below : trigger.above !== undefined ? found.price > trigger.above : !!base && found.price < base.price;
      const change = met && !prev.met ? { watch: 'price' as const, price: found.price, currency: found.currency } : undefined;
      return { kind: 'done', memory: { base: base ?? found, last: found.price, met }, ...(change ? { change } : {}) };
    }
    case 'stock': {
      const change = found.inStock && !prev.met ? { watch: 'stock' as const } : undefined;
      return { kind: 'done', memory: { base: found, met: found.inStock }, ...(change ? { change } : {}) };
    }
    case 'text': {
      const base = prev.base?.watch === 'text' ? prev.base : undefined;
      // 뽑은 값과 글 전체의 해시는 견줄 수 없다: 기준을 새로 잡는다.
      if (!base || base.whole !== found.whole) return { kind: 'done', memory: { base: found } };
      if (sameText(base.value, found.value)) return { kind: 'done', memory: prev };
      if (!pending) return { kind: 'confirm', memory: { ...prev, pending: found } };
      if (!(pending.watch === 'text' && sameText(pending.value, found.value))) return { kind: 'done', memory: prev };
      return { kind: 'done', memory: { base: found }, change: { watch: 'text', value: found.value, ...(found.whole ? { whole: true as const } : {}) } };
    }
    case 'items': {
      const seen = prev.seen ?? [];
      const remember = (titles: string[]): Memory => ({ seen: [...titles, ...seen.filter((t) => !has(titles, t))].slice(0, SEEN_MAX) });
      if (first) return { kind: 'done', memory: remember(found.items) };
      const fresh = found.items.filter((t) => !has(seen, t));
      if (fresh.length === 0) return { kind: 'done', memory: remember(found.items) };
      if (!pending) return { kind: 'confirm', memory: { ...prev, pending: found } };
      // 두 번 다 보인 새 제목만 알린다. 광고처럼 바뀌는 것은 남지 않는다.
      const twice = pending.watch === 'items' ? fresh.filter((t) => has(pending.items, t)) : [];
      if (twice.length === 0) return { kind: 'done', memory: prev };
      return { kind: 'done', memory: remember(found.items.filter((t) => has(seen, t) || has(twice, t))), change: { watch: 'items', items: twice } };
    }
  }
}
