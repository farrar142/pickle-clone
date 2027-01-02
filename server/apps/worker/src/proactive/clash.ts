// 새로 생기거나 바뀐 일정이 다른 일정과 겹치는지 코드로 본다(명세 22 §3). 종일 일정은 시각이 없어 보지 않는다.
import { isOff, muted, proactiveOf, sinceOn } from '@pickle/core/base/proactive.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { MASKED_NUMBER, outsideLine } from '@pickle/core/connect/mask.js';
import type { CalendarWatch, WatchedEvent } from '../connect/calendarWatch.js';
import type { Clash, ClashEvent } from './suggestions.js';

/** 확인 한 번에 겹침을 보는 일정의 수. */
const LOOKED_MAX = 10;
const LONG_NUMBER = /\d(?:[\s-]?\d){6,}/g;

type Timed = WatchedEvent & { start: Date; end: Date };
const timed = (e: WatchedEvent): e is Timed => !e.cancelled && !e.declined && !e.recurring && !e.allDay && !!e.start && !!e.end;

const kept = (e: Timed): ClashEvent => ({ id: e.id, title: outsideLine(e.title.replace(LONG_NUMBER, MASKED_NUMBER), 60), start: e.start.toISOString(), end: e.end.toISOString() });

export async function findClashes(deps: FeatureDeps, o: { userId: string; since: Date; watch: CalendarWatch; events: readonly WatchedEvent[] }): Promise<Clash[]> {
  const proactive = await proactiveOf(deps.db, o.userId);
  if (isOff(proactive, 'calendar')) return [];
  const since = sinceOn(proactive, 'calendar', o.since);
  const now = deps.now();
  const changed = o.events
    .filter(timed)
    .filter((e) => e.updated >= since && e.end > now && !muted(proactive.mutes, { titles: [e.title] }))
    .slice(0, LOOKED_MAX);
  const out: Clash[] = [];
  const paired = new Set<string>();
  for (const e of changed) {
    if (paired.has(e.id)) continue;
    const other = (await o.watch.list(e.start, e.end))
      .filter(timed)
      .find((x) => x.id !== e.id && x.start < e.end && e.start < x.end && !muted(proactive.mutes, { titles: [x.title] }));
    if (!other) continue;
    const ids = changed.some((c) => c.id === other.id) ? [e.id, other.id] : [e.id];
    for (const id of ids) paired.add(id);
    out.push({ events: [kept(e), kept(other)], changed: ids });
  }
  return out;
}
