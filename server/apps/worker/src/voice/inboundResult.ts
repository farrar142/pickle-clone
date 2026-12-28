// 걸어 온 전화의 말풍선·알림·보관 기간(명세 14 §9·§18.1). 상대의 말은 모델 이력에 싣지 않는다(`record`).
import { and, asc, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { phoneCalls, phoneInbound, phoneInboundLines, phoneUsage } from '@pickle/db';
import { INBOUND_RECORD, inboundClientId, postMessage } from '@pickle/events';
import { INBOUND_LIMITS, isPhoneNight } from '@pickle/protocol';
import type { FeatureDeps } from '../feature.js';
import { REAL_PHONE_TITLE } from './realPhoneResult.js';

type Deps = Pick<FeatureDeps, 'db' | 'redis' | 'push' | 'now'>;

export function inboundText(label: string, said: string[], refused: boolean): string {
  const words = [...said.join(' ')];
  const heard = words.length > INBOUND_LIMITS.textMax ? `${words.slice(0, INBOUND_LIMITS.textMax - 1).join('')}…` : words.join('');
  return [
    `「${label}」 번호로 걸려 온 전화예요. 누가 걸었는지는 확인되지 않았어요.`,
    heard ? `남긴 말: ${heard}` : '남긴 말은 없어요.',
    refused ? '「다시 전화하지 말라」는 말이 있었어요.' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 주인이 있고 받은 통화면 채팅에 올린다. 여러 번 불러도 하나다. 알릴 것이 있으면 상대 이름을 돌려준다. */
async function postInbound(deps: Deps, inboundId: string): Promise<string | null> {
  const [row] = await deps.db
    .select({ userId: phoneInbound.userId, refused: phoneInbound.refused, label: phoneCalls.label, answeredAt: phoneUsage.answeredAt })
    .from(phoneInbound)
    .innerJoin(phoneCalls, eq(phoneCalls.id, phoneInbound.phoneCallId))
    .leftJoin(phoneUsage, eq(phoneUsage.callId, phoneInbound.id))
    .where(and(eq(phoneInbound.id, inboundId), isNotNull(phoneInbound.endedAt)));
  if (!row?.userId || !row.answeredAt) return null;
  const said = await deps.db
    .select({ speaker: phoneInboundLines.speaker, text: phoneInboundLines.text })
    .from(phoneInboundLines)
    .where(eq(phoneInboundLines.inboundId, inboundId))
    .orderBy(asc(phoneInboundLines.seq));
  const text = inboundText(row.label, said.filter((l) => l.speaker === 'other').map((l) => l.text), row.refused);
  await postMessage(deps.db, deps.redis, {
    userId: row.userId,
    role: 'pickle',
    kind: 'text',
    body: { text, fromCall: inboundId, record: `${INBOUND_RECORD} · ${row.label}` },
    clientId: inboundClientId(inboundId),
  });
  return row.label;
}

/**
 * 끝난 걸어 온 전화 가운데 아직 알리지 않은 것: 채팅에는 바로 올리고, 알림은 밤(23~8시)이면 아침에 모아서 보낸다.
 * 주인을 모르는 기록은 보관 기간이 지나면 지운다.
 */
export async function sweepInbound(deps: Deps): Promise<void> {
  const now = deps.now();
  await deps.db.delete(phoneInbound).where(and(isNull(phoneInbound.userId), lt(phoneInbound.startedAt, new Date(now.getTime() - INBOUND_LIMITS.keepUnownedMs))));
  const pending = await deps.db
    .select({ id: phoneInbound.id, userId: phoneInbound.userId })
    .from(phoneInbound)
    .where(and(isNotNull(phoneInbound.userId), isNotNull(phoneInbound.endedAt), isNull(phoneInbound.noticedAt)))
    .orderBy(asc(phoneInbound.startedAt));
  const notices = new Map<string, Array<{ id: string; label: string }>>();
  for (const { id, userId } of pending) {
    const label = await postInbound(deps, id);
    if (label !== null && isPhoneNight(now)) continue;
    // 먼저 적은 쪽만 보낸다.
    const claimed = await deps.db.update(phoneInbound).set({ noticedAt: now }).where(and(eq(phoneInbound.id, id), isNull(phoneInbound.noticedAt))).returning({ id: phoneInbound.id });
    if (label === null || !claimed.length) continue;
    notices.set(userId!, [...(notices.get(userId!) ?? []), { id, label }]);
  }
  for (const [userId, list] of notices) {
    const last = list.at(-1)!;
    const body = list.length === 1 ? `「${last.label}」 번호로 전화가 걸려 왔어요.` : `걸려 온 전화가 ${list.length}통 있어요.`;
    await deps.push.sendNotice?.(userId, { type: 'phone', phoneCallId: last.id, title: REAL_PHONE_TITLE, body });
  }
}
