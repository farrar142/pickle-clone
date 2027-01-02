// 먼저 말하기의 끄기(명세 22 §9): 갈래별로 껐는지, 다시 켠 때, 특정 대상.
import { eq } from 'drizzle-orm';
import type { ProactiveKind } from '@pickle/agent';
import { users, type DbExecutor } from '@pickle/db';

export interface Mute {
  type: 'sender' | 'word' | 'ad';
  value: string;
}

export interface Proactive {
  off: Record<string, { off?: true; since?: string }>;
  mutes: Mute[];
}

export async function proactiveOf(db: DbExecutor, userId: string): Promise<Proactive> {
  const [u] = await db.select({ off: users.proactiveOff, mutes: users.proactiveMutes }).from(users).where(eq(users.id, userId));
  return { off: u?.off ?? {}, mutes: u?.mutes ?? [] };
}

export const isOff = (p: Proactive, kind: ProactiveKind): boolean => p.off[kind]?.off === true;

/** [base] 와 갈래를 마지막으로 다시 켠 때 가운데 늦은 것. 이 뒤의 것만 본다. */
export function sinceOn(p: Proactive, kind: ProactiveKind, base: Date): Date {
  const since = Date.parse(p.off[kind]?.since ?? '');
  return since > base.getTime() ? new Date(since) : base;
}

const fold = (text: string) => text.toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim();

/** 사용자가 알리지 말라고 한 보낸이·낱말인가. 광고는 갈래와 상관없이 이미 거른다. */
export function muted(mutes: readonly Mute[], target: { from?: string; titles: readonly string[] }): boolean {
  return mutes.some((m) => {
    if (m.type === 'sender') return !!target.from && fold(target.from).includes(fold(m.value));
    return m.type === 'word' && target.titles.some((t) => fold(t).includes(fold(m.value)));
  });
}

/** 보여 준 제안이 말로 답을 받는 동안. */
export const SUGGESTION_TTL_MS = 24 * 3_600_000;
