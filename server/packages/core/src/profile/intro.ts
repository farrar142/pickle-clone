// 소개 초안 카드(`pending_actions` 의 `profile_intro`, 명세 21 §16.7). 초안은 카드에만 두고, 고르기 전에는 프로필에 쓰지 않는다.
import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { accountProfiles, cards, pendingActions, type Db, type DbExecutor } from '@pickle/db';
import { insertCard, patchCardTx, publishEnvelope, type Envelope } from '@pickle/events';
import { PROFILE_INTRO_CARD_REF, type ProfileIntroCardState } from '@pickle/protocol';
import type { Redis } from 'ioredis';

export interface ProfileIntroPayload {
  bio: string;
  lightIntro: string;
  /** 초안을 낸 때의 프로필 버전. 그 뒤에 바뀌었으면 한 번 알리고 다시 받는다. */
  baseVersion: number;
}

/** 프로필 행을 잠가 돌려준다. 없으면 만든다. */
export async function lockProfile(tx: DbExecutor, userId: string) {
  await tx.insert(accountProfiles).values({ userId, publicId: randomBytes(9).toString('base64url') }).onConflictDoNothing({ target: accountProfiles.userId });
  const [row] = await tx.select().from(accountProfiles).where(eq(accountProfiles.userId, userId)).for('update');
  return row!;
}

/** 열린 초안 카드를 닫거나 알림을 단다. 발행은 부르는 쪽이 커밋 뒤에 한다. */
export async function patchIntroCardTx(
  tx: DbExecutor,
  o: { userId: string; action: typeof pendingActions.$inferSelect; state: 'open' | 'done' | 'dismissed'; statusText: string; baseVersion?: number },
): Promise<Envelope | null> {
  const version = o.action.version + 1;
  const payload = { ...(o.action.payload as ProfileIntroPayload), ...(o.baseVersion === undefined ? {} : { baseVersion: o.baseVersion }) };
  await tx.update(pendingActions).set({ payload, version, state: o.state }).where(eq(pendingActions.id, o.action.id));
  const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, o.action.id)).limit(1);
  if (!card) return null;
  return (await patchCardTx(tx, { userId: o.userId, cardId: card.id, ops: [{ op: 'replace', path: '/status', value: o.state }, { op: 'replace', path: '/statusText', value: o.statusText }, { op: 'replace', path: '/version', value: version }] })).env;
}

/** 초안 카드를 낸다. 앞의 열린 초안은 닫는다. */
export async function offerIntroDraft(db: Db, redis: Redis, o: { userId: string; bio: string; lightIntro: string }): Promise<void> {
  const envs = await db.transaction(async (tx) => {
    const profile = await lockProfile(tx, o.userId);
    const open = await tx.select().from(pendingActions).where(and(eq(pendingActions.userId, o.userId), eq(pendingActions.kind, 'profile_intro'), eq(pendingActions.state, 'open'))).for('update');
    const out: Envelope[] = [];
    for (const action of open) {
      const env = await patchIntroCardTx(tx, { userId: o.userId, action, state: 'dismissed', statusText: '새 초안이 있어요' });
      if (env) out.push(env);
    }
    const payload: ProfileIntroPayload = { bio: o.bio, lightIntro: o.lightIntro, baseVersion: profile.version };
    const [action] = await tx.insert(pendingActions).values({ userId: o.userId, kind: 'profile_intro', payload }).returning();
    const state: ProfileIntroCardState = { actionId: action!.id, version: 0, bio: o.bio, lightIntro: o.lightIntro, status: 'open', statusText: null };
    return [...out, ...(await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: PROFILE_INTRO_CARD_REF, state })).envs];
  });
  for (const env of envs) await publishEnvelope(redis, o.userId, env);
}
