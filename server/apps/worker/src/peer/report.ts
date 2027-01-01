// 용건이 끝나면 상대의 말을 채팅으로 옮긴다(명세 21 §4). `peer` 큐의 job 하나이고, 용건마다 사람마다 말풍선 하나다.
import { and, eq, sql } from 'drizzle-orm';
import { withoutUsage } from '@pickle/agent';
import { messages, peerErrands, peerUsage } from '@pickle/db';
import { isGone, ensureUsage, userLocale } from '@pickle/events';
import type { ClosedReason } from '@pickle/protocol';
import { billUsage } from '@pickle/core/base/usage.js';
import {
  answerArrivedText, errandText, PEER_BUBBLE_MAX, PEER_READER, peerPrefix, postPeerBubble, readableErrand, readPeer, toldArrivedText,
  type Errand, type PeerReaderDeps,
} from '@pickle/core/peer/outside.js';
import { ASK_ALERTS_PER_DAY, kstDay } from './cards.js';

type Readable = NonNullable<Awaited<ReturnType<typeof readableErrand>>>;

/** 확정·마침·상한·만료. 그만둔 것과 실패는 전할 답이 없다. */
const REPORTED: readonly (ClosedReason | null)[] = ['agreed', 'done', 'limit', 'expired'];

export const answerClientId = (errandId: string): string => `peer-answer:${errandId}`;
export const toldClientId = (errandId: string): string => `peer-told:${errandId}`;

async function posted(deps: PeerReaderDeps, userId: string, clientId: string): Promise<boolean> {
  // rewound-ok: 이미 냈는지 찾는다
  const [m] = await deps.db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, clientId))).limit(1);
  return !!m;
}

/** 상대별 하루 알림 한도(명세 05 §9) 안이면 하나를 세고 true. */
async function countAlert(deps: PeerReaderDeps, userId: string, peerUserId: string, day: string): Promise<boolean> {
  const [counted] = await deps.db
    .insert(peerUsage)
    .values({ userId, peerUserId, day, alerts: 1 })
    .onConflictDoUpdate({ target: [peerUsage.userId, peerUsage.peerUserId, peerUsage.day], set: { alerts: sql`${peerUsage.alerts} + 1` }, setWhere: sql`${peerUsage.alerts} < ${ASK_ALERTS_PER_DAY}` })
    .returning({ alerts: peerUsage.alerts });
  return !!counted;
}

/** 알림을 내지 못했으면 센 것을 되돌린다. */
async function uncountAlert(deps: PeerReaderDeps, userId: string, peerUserId: string, day: string): Promise<void> {
  await deps.db
    .update(peerUsage)
    .set({ alerts: sql`${peerUsage.alerts} - 1` })
    .where(and(eq(peerUsage.userId, userId), eq(peerUsage.peerUserId, peerUserId), eq(peerUsage.day, day)));
}

async function report(deps: PeerReaderDeps, e: Errand, kind: 'answer' | 'told'): Promise<void> {
  const userId = kind === 'answer' ? e.requesterId : e.responderId;
  const clientId = kind === 'answer' ? answerClientId(e.id) : toldClientId(e.id);
  if ((await isGone(deps.db, userId)) || (await posted(deps, userId, clientId))) return;
  const found = await readableErrand(deps.db, userId, e.id);
  if (!found) return;
  const text = await errandText(deps.db, userId, found);
  if (!text.heard) return;
  const day = kstDay(deps.now());
  if (kind === 'told' && !(await countAlert(deps, userId, found.otherId, day))) return;
  try {
    await summarize(deps, e.id, kind, userId, clientId, found, text.lines);
  } finally {
    if (kind === 'told' && !(await posted(deps, userId, clientId))) await uncountAlert(deps, userId, found.otherId, day);
  }
}

async function summarize(deps: PeerReaderDeps, errandId: string, kind: 'answer' | 'told', userId: string, clientId: string, found: Readable, lines: string[]): Promise<void> {
  const prefix = peerPrefix[kind][await userLocale(deps.db, userId)](found.name);
  const read = () => readPeer(deps, { userId, system: PEER_READER[kind], prompt: lines.join('\n\n'), max: PEER_BUBBLE_MAX - [...prefix].length });
  // 내가 시작한 용건의 답만 깎는다. 남이 시작한 용건의 말을 읽는 것은 아니다.
  const summary = kind === 'told' ? await withoutUsage('peer_incoming', read) : (await ensureUsage(deps.db, deps.redis, userId, deps.now())) ? await billUsage(deps, userId, read) : null;
  // 읽는 사이에 상대를 삭제·차단했으면 내지 않는다.
  if (!(await readableErrand(deps.db, userId, errandId))) return;
  const fixed = kind === 'answer' ? answerArrivedText : toldArrivedText;
  await postPeerBubble(deps, { userId, errandId, clientId, text: summary ? `${prefix}${summary}` : fixed(found.name), external: !!summary });
}

export async function reportErrand(deps: PeerReaderDeps, errandId: string): Promise<void> {
  const [e] = await deps.db.select().from(peerErrands).where(eq(peerErrands.id, errandId));
  if (!e || e.state !== 'closed' || !REPORTED.includes(e.closedReason)) return;
  await report(deps, e, 'answer');
  await report(deps, e, 'told');
}
