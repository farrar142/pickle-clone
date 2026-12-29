import { and, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { appendEvent, pickles, users, type Db } from '@pickle/db';
import { postMessage, publishEnvelope, publishStatus } from '@pickle/events';
import { AUTONOMY_OPTIONS, type ChoiceBody } from '@pickle/protocol';
import { CHOICE_PROMPT, introTexts } from '@pickle/core/base/texts.js';
import type { WorkspaceProvisioner } from './computer/workspace.js';

export interface SetupDeps {
  db: Db;
  redis: Redis;
  workspace: WorkspaceProvisioner;
  now?: () => Date;
}

/**
 * 피클 세팅(명세 §5): 작업 공간 → 자기소개 말풍선 → 자율 수준 3택 → `ready_at`·`autonomy` 단계·`pickle.ready`.
 * 다시 돌려도 안전하다(말풍선은 고정 clientId, 마무리는 조건부 UPDATE). 중간에 죽은 세팅은 그대로 이어서 끝낸다.
 */
export async function runSetup(deps: SetupDeps, userId: string): Promise<void> {
  const { db, redis } = deps;
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const [p] = await db.select().from(pickles).where(eq(pickles.userId, userId)).limit(1);
  if (!u || !p || p.readyAt) return; // 없는 사용자, 또는 이미 끝난 세팅

  await deps.workspace.ensure(userId);

  await publishStatus(redis, userId, '쓰는 중');
  try {
    for (const [i, text] of introTexts(u.name ?? '').entries()) {
      await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text }, clientId: `setup:intro:${i}` });
    }
    const body: ChoiceBody = { purpose: 'autonomy', text: CHOICE_PROMPT, options: [...AUTONOMY_OPTIONS] };
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'choice', body: body as unknown as Record<string, unknown>, clientId: 'setup:choice' });
  } finally {
    await publishStatus(redis, userId, null);
  }

  // 마무리는 한 번만 이긴다.
  const env = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(pickles)
      .set({ readyAt: (deps.now ?? (() => new Date()))() })
      .where(and(eq(pickles.userId, userId), isNull(pickles.readyAt)))
      .returning({ id: pickles.id });
    if (!row) return null;
    await tx.update(users).set({ onboardingStep: 'autonomy' }).where(and(eq(users.id, userId), eq(users.onboardingStep, 'setting')));
    const ev = await appendEvent(tx, userId, 'pickle.ready', {});
    return { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload };
  });
  if (env) await publishEnvelope(redis, userId, env);
}

/** 시작 때: 세팅 단계에서 멈춘 사용자(큐가 비었거나 worker 가 죽었던 경우)를 다시 줄 세운다. */
export async function recoverSetups(db: Db, enqueue: (userId: string) => Promise<void>): Promise<number> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.onboardingStep, 'setting'));
  for (const r of rows) await enqueue(r.id);
  return rows.length;
}
