// 대화 차례의 피클끼리 대화(명세 05 §4·§6): 프롬프트에 넣는 연락처·용건, 그리고 `talk_to_contact`·`cancel_errand`·`remember_fact`.
import { and, asc, desc, eq, gte, inArray, isNull, ne, or, sql, type AnyColumn } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  ALLOW_THIS_TIME,
  hitsNever,
  stripNever,
  type ModelRouter,
  CANCEL_ERRAND,
  factNotice,
  idSuffix,
  namesRecipient,
  relaysOnly,
  tellsOnly,
  parseCancelErrandInput,
  parseRememberInput,
  parseTalkInput,
  READ_ERRAND,
  parseReadErrandInput,
  REMEMBER_FACT,
  TALK_TO_CONTACT,
  OFFER_INVITE,
  type AgentCall,
  type PromptErrand,
  type PromptPeer,
  withModelPurpose,
} from '@pickle/agent';
import { contactGroupMembers, contactGroups, contacts, facts, messages, peerErrands, peerProposals, peerQuestions, tasks, users, type Db, pickles } from '@pickle/db';
import { bumpShareVersion, cancelErrand, contactNames, identityKey, openErrand, neverTexts, postMessageTx, publishEnvelope, type OpenRefusal, type PeerDeps, peerAlias, pendingFriendRequests } from '@pickle/events';
import { categoryMinLevel, FACT_TEXT_MAX, isSecretFact, type ClosedReason } from '@pickle/protocol';
import { errandText, PEER_BUBBLE_MAX, PEER_READER, postPeerBubble, readableErrand, readPeer, type PeerReaderDeps } from './outside.js';
import { peerNames } from '../base/appointments.js';
import { loadPeople, NOT_CALLED_TEXT, pickRecipient, whichPersonText } from '../base/recipients.js';
import { NOTICE_SENT_TEXT, QUOTE_MISMATCH_TEXT, type SettingResult } from '../base/settings.js';

const PROMPT_CONTACTS_MAX = 50;
const PAST_ERRANDS_MAX = 10;
const PAST_MS = 7 * 24 * 60 * 60 * 1000;

const ENDED: Record<ClosedReason, string> = { agreed: '확정함', done: '이야기를 마침', limit: '말을 다 써서 끝남', expired: '답이 없어 끝남', declined: '거절됨', cancelled: '그만둠', failed: '하지 못함' };

/** 상대가 걸어 진행 중인 것과 지난 7일에 끝난 것. 삭제한 상대의 것은 싣지 않는다. */
async function pastErrands(db: Db, userId: string, now: Date, name: (otherId: string) => string, known: ReadonlySet<string>): Promise<PromptErrand[]> {
  if (known.size === 0) return [];
  const endedAt = sql<Date>`coalesce(${peerErrands.closedAt}, ${peerErrands.createdAt})`;
  const seen = await db
    .select()
    .from(peerErrands)
    .where(
      and(
        // 상한을 걸기 전에 아는 사람의 것만 고른다.
        or(and(eq(peerErrands.requesterId, userId), inArray(peerErrands.responderId, [...known])), and(eq(peerErrands.responderId, userId), eq(peerErrands.noRedeliver, false), inArray(peerErrands.requesterId, [...known]))),
        or(
          and(eq(peerErrands.responderId, userId), inArray(peerErrands.state, ['active', 'waiting_owner'])),
          and(eq(peerErrands.state, 'closed'), sql`${endedAt} >= ${new Date(now.getTime() - PAST_MS).toISOString()}`),
        ),
      ),
    )
    .orderBy(desc(endedAt))
    .limit(PAST_ERRANDS_MAX);
  if (seen.length === 0) return [];
  // rewound-ok: 말풍선을 낸 적이 있는지 본다
  const bubbles = await db.select({ clientId: messages.clientId }).from(messages).where(and(eq(messages.userId, userId), inArray(messages.clientId, seen.flatMap((e) => [`peer-answer:${e.id}`, `peer-told:${e.id}`]))));
  const answered = new Set(bubbles.map((b) => b.clientId!.split(':')[1]!));
  return seen.map((e) => {
    const mine = e.requesterId === userId;
    return {
      id: e.id,
      alias: name(mine ? e.responderId : e.requesterId),
      ...(mine ? { quote: e.quote } : {}),
      state: e.state === 'closed' ? ENDED[e.closedReason!] : '이야기하는 중',
      ...(e.state === 'closed' ? { endedAt: e.closedAt ?? e.createdAt } : {}),
      bubble: answered.has(e.id),
    };
  });
}

/** 대화 차례가 보는 연락처·용건. 연락처가 없으면 도구도 절도 없다. */
export async function peerState(db: Db, userId: string, now: Date = new Date()): Promise<PromptPeer> {
  let list = await db.select({ id: contacts.id, alias: contacts.alias, peer: contacts.peerUserId }).from(contacts).where(eq(contacts.userId, userId)).orderBy(asc(contacts.createdAt), asc(contacts.id));
  let more = false;
  if (identityKey()) {
    const names = await contactNames(db, userId);
    list = list.map((c) => ({ ...c, alias: names.get(c.id)?.name ?? c.alias }));
    if (list.length > PROMPT_CONTACTS_MAX) {
      // 최근에 용건을 주고받은 사람부터. 용건이 없으면 나중에 추가한 사람부터다.
      const used = await db
        .select({ requester: peerErrands.requesterId, responder: peerErrands.responderId })
        .from(peerErrands)
        .where(or(eq(peerErrands.requesterId, userId), eq(peerErrands.responderId, userId)))
        .orderBy(desc(peerErrands.createdAt));
      const rank = new Map<string, number>();
      for (const u of used) {
        const other = u.requester === userId ? u.responder : u.requester;
        if (!rank.has(other)) rank.set(other, rank.size);
      }
      list = list.reverse().sort((a, b) => (rank.get(a.peer) ?? rank.size) - (rank.get(b.peer) ?? rank.size)).slice(0, PROMPT_CONTACTS_MAX);
      more = true;
    }
  }
  const grouped = await db
    .select({ contactId: contactGroupMembers.contactId, name: contactGroups.name })
    .from(contactGroupMembers)
    .innerJoin(contactGroups, eq(contactGroups.id, contactGroupMembers.groupId))
    .where(eq(contactGroups.userId, userId))
    .orderBy(asc(contactGroups.createdAt), asc(contactGroups.id));
  const groupsOf = (contactId: string) => grouped.filter((g) => g.contactId === contactId).map((g) => g.name);
  const name = await peerNames(db, userId);
  const mine = await db
    .select()
    .from(peerErrands)
    .where(and(eq(peerErrands.requesterId, userId), ne(peerErrands.state, 'closed')))
    .orderBy(asc(peerErrands.createdAt));
  // 답해야 하는 것: 내게 온 질문과, 내가 아직 답하지 않은 확인. 내용은 읽지 않는다.
  const questions = await db
    .select({ requesterId: peerErrands.requesterId, responderId: peerErrands.responderId })
    .from(peerQuestions)
    .innerJoin(peerErrands, eq(peerErrands.id, peerQuestions.errandId))
    .where(and(eq(peerQuestions.userId, userId), eq(peerQuestions.status, 'open')));
  const proposals = await db
    .select({ requesterId: peerErrands.requesterId, responderId: peerErrands.responderId, noRedeliver: peerErrands.noRedeliver, kind: peerProposals.kind, target: peerProposals.targetUserId, requesterAnswer: peerProposals.requesterAnswer, responderAnswer: peerProposals.responderAnswer })
    .from(peerProposals)
    .innerJoin(peerErrands, eq(peerErrands.id, peerProposals.errandId))
    .where(eq(peerProposals.status, 'open'));
  const open = proposals.filter((p) => {
    const requester = p.requesterId === userId;
    if (!requester && (p.responderId !== userId || p.noRedeliver)) return false;
    if (p.kind === 'action') return p.target === userId;
    return (requester ? p.requesterAnswer : p.responderAnswer) === null;
  });
  const awaitingMe = [...questions, ...open].map((r) => name(r.requesterId === userId ? r.responderId : r.requesterId));
  const requests = await pendingFriendRequests(db, userId);
  const askers = requests.length
    ? await db.select({ id: users.id, name: users.name, contactId: pickles.contactId }).from(users).leftJoin(pickles, eq(pickles.userId, users.id)).where(inArray(users.id, requests.map((r) => r.fromUserId)))
    : [];
  // 연락처 목록은 프롬프트에 싣는 수가 정해져 있어, 아는 사람은 따로 읽는다.
  const known = new Set((await db.select({ peer: contacts.peerUserId }).from(contacts).where(eq(contacts.userId, userId))).map((c) => c.peer));
  const past = await pastErrands(db, userId, now, name, known);
  return {
    ...(past.length ? { past } : {}),
    ...(askers.length ? { friendRequests: askers.map((a) => peerAlias(a.name, a.contactId ?? a.id.toUpperCase())) } : {}),
    contacts: list.map((c) => ({ id: c.id, alias: c.alias, groups: groupsOf(c.id) })),
    ...(more ? { more } : {}),
    // 연결 여부가 드러나지 않게 `held` 와 `active` 는 같은 말이다.
    errands: mine.map((e) => ({ id: e.id, alias: name(e.responderId), quote: e.quote, state: '답을 기다리는 중' })),
    awaitingMe: [...new Set(awaitingMe)],
  };
}

export interface PeerToolContext {
  db: Db;
  redis: Redis;
  userId: string;
  messageId: string;
  /** 이 말이 저장된 때. 다시 도는 차례가 같은 용건을 두 번 열지 않게 한다. */
  saidAt: Date;
  /** 주인의 이번 말. */
  said: string;
  /** 바로 앞의 주인 말. */
  before: string;
  /** 용건 서비스. 없으면 용건 도구를 주지 않는다. */
  peer?: PeerDeps;
  /** 번호 인증을 켠 서버만: 주소록 키와 이번 차례에 `find_phonebook` 에 준 이름들(명세 17 §7). */
  book?: { secret: string; sought: readonly string[] };
  /** 있으면 read_errand 가 읽는 모델을 부른다. */
  reader?: PeerReaderDeps;
  /** 부탁에서 「말하지 않는 것」을 빼는 데 쓴다. 없으면 그대로 든 줄만 막는다. */
  router?: ModelRouter;
}

export interface PeerResult extends SettingResult {
  /** 모델이 아무 말도 없을 때 대신 하는 말. */
  fallback?: string;
  /** 이 차례의 답에 「초대 링크 만들기」 버튼을 붙인다. */
  invite?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 「이번 일에만」: 내 용건 하나나 내 작업 하나에 사용자의 말을 덧붙인다(명세 16 §3). */
async function allow(c: PeerToolContext, call: AgentCall): Promise<PeerResult> {
  const fail = (text: string): PeerResult => ({ call, ok: false, text });
  const input = (call.input ?? {}) as { id?: unknown; quote?: unknown };
  const id = typeof input.id === 'string' && UUID.test(input.id) ? input.id : null;
  const quote = typeof input.quote === 'string' ? input.quote.trim() : '';
  if (!id || !quote) return fail('id 는 시스템 프롬프트의 용건·작업 id, quote 는 사용자의 말에서 옮긴 글이다. 고쳐서 다시 부른다.');
  if (!c.said.includes(quote)) return fail(QUOTE_MISMATCH_TEXT);
  // 용건이면 그 상대에게만 말하지 않는 것도 뺀다.
  const [errand] = await c.db.select({ peerId: peerErrands.responderId }).from(peerErrands).where(and(eq(peerErrands.id, id), eq(peerErrands.requesterId, c.userId)));
  const { kept, removed } = await withoutNever(c, quote, await neverTexts(c.db, c.userId, errand?.peerId ?? 'anyone'));
  if (!kept) return fail(`말하지 않는 것에 있는 내용이라 적지 않았다. ${LEFT_OUT}`);
  const added = (column: AnyColumn) => sql`concat_ws(E'\\n', ${column}, ${kept}::text)`;
  const errands = await c.db
    .update(peerErrands)
    .set({ allowQuote: added(peerErrands.allowQuote) })
    .where(and(eq(peerErrands.id, id), eq(peerErrands.requesterId, c.userId), ne(peerErrands.state, 'closed')))
    .returning({ id: peerErrands.id });
  const mine = errands.length
    ? errands
    : await c.db.update(tasks).set({ allowQuote: added(tasks.allowQuote) }).where(and(eq(tasks.id, id), eq(tasks.userId, c.userId), isNull(tasks.peerErrandId))).returning({ id: tasks.id });
  return mine.length ? { call, ok: true, text: `이 일에만 말해도 되는 것으로 적었다. 저장한 공개 범위와 당부는 그대로다.${removed ? ` 말하지 않는 것은 뺐다. ${LEFT_OUT}` : ''}` } : fail('그런 용건·작업이 없다. 적었다고 말하지 않는다.');
}

const LEFT_OUT = '그 부분은 빼고 진행한다고 사용자에게 알린다.';

/** 「이번만 알려 줘」라고 해도 말하지 않는 것은 빼고 진행한다(명세 21 §16.15). */
async function withoutNever(c: PeerToolContext, text: string, never: string[]): Promise<{ kept: string; removed: boolean }> {
  if (!never.length) return { kept: text, removed: false };
  if (c.router) return stripNever(c.router, { text, never });
  return hitsNever(text, never) ? { kept: '', removed: true } : { kept: text, removed: false };
}

const NO_RECIPIENT_TEXT = 'quote 나 받는 사람이 사용자의 말에서 확인되지 않아 보내지 않았다. 사용자에게 누구에게 무엇을 물을지 되묻는다.';

export const LIMIT_NOTICES: Record<OpenRefusal, (alias: string) => string> = {
  unavailable: (alias) => `${alias}님에게는 지금 보낼 수 없어요.`,
  concurrent: (alias) => `${alias}님과 진행 중인 용건이 3개라 보내지 않았어요. 하나가 끝나면 다시 말해 주세요.`,
  daily: (alias) => `${alias}님께 하루에 물을 수 있는 횟수를 다 써서 보내지 않았어요. 내일 다시 말해 주세요.`,
  daily_total: () => '하루에 물을 수 있는 횟수를 다 써서 보내지 않았어요. 내일 다시 말해 주세요.',
};

const REFUSALS: Record<OpenRefusal | 'not_contact', string> = {
  not_contact: '연락처에 없어 보내지 않았다.',
  concurrent: '이 상대와 진행 중인 용건이 3개라 새로 열지 않았다.',
  daily: '이 상대에게 오늘 열 수 있는 용건을 다 써서 새로 열지 않았다.',
  daily_total: '오늘 열 수 있는 용건을 다 써서 새로 열지 않았다.',
  unavailable: '지금은 이 상대에게 보낼 수 없어 보내지 않았다. 까닭은 알 수 없으니 짐작해 말하지 않는다.',
};

const RELAY_REFUSAL = {
  text: `작업을 만들지 않았다. 연락처 사람에게 말을 전하거나 묻기만 하는 부탁은 작업이 아니라 ${TALK_TO_CONTACT} 를 부른다(ask_permission·웹 도구 아님).`,
  fallback: '말을 전하지 못했어요. 누구에게 무엇을 전할지 다시 말해 주세요.',
};

/**
 * 작업이 되려던 호출 [calls] 가운데, 이번 말이 피클 연락처에게 전하기만 하는 부탁이라 돌려보내는 것. 그런 부탁이 아니면 빈 배열.
 * 작업에는 `talk_to_contact` 가 없다.
 */
export async function relayRefusals(c: PeerToolContext, calls: readonly AgentCall[], rules = false) {
  if (calls.length === 0 || !c.peer || !relaysOnly(c.said)) return [];
  const said = [c.said, c.before];
  const mine = await c.db.select({ id: contacts.id, alias: contacts.alias }).from(contacts).where(eq(contacts.userId, c.userId));
  let reaches: boolean;
  if (c.book) {
    const people = await loadPeople(c.db, c.book.secret, c.userId);
    reaches = mine.some((m) => pickRecipient(people, { contactId: m.id, said, sought: c.book!.sought }).ok);
  } else {
    reaches = mine.some((m) => namesRecipient(c.said, m.alias) && mine.filter((o) => o.alias === m.alias).length === 1);
  }
  // 작업의 허락 카드 대신 대화에서 묻는다.
  const refusal = rules ? { ...RELAY_REFUSAL, text: `${RELAY_REFUSAL.text} 사용자가 정해 둔 예외에 보내기 전에 물으라는 것이 있으면 아직 부르지 말고 먼저 말로 묻는다.` } : RELAY_REFUSAL;
  return reaches ? calls.map((call) => ({ call, ok: false, ...refusal })) : [];
}

async function talk(c: PeerToolContext, call: AgentCall): Promise<PeerResult> {
  const fail = (text: string): PeerResult => ({ call, ok: false, text });
  const input = parseTalkInput(call.input);
  if (!input.ok) return fail(input.error);
  const [contact] = UUID.test(input.contactId) ? await c.db.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.userId, c.userId))) : [];
  if (!contact || !c.peer) return fail(REFUSALS.not_contact);
  const said = [c.said, c.before];
  if (!said.some((s) => s.includes(input.quote))) return fail(NO_RECIPIENT_TEXT);
  let name = contact.alias;
  if (c.book) {
    const people = await loadPeople(c.db, c.book.secret, c.userId);
    const picked = pickRecipient(people, { contactId: contact.id, said, sought: c.book.sought });
    if (!picked.ok) return fail(picked.many ? whichPersonText(picked.many) : NOT_CALLED_TEXT);
    name = people.find((p) => p.contactId === contact.id)!.label;
  } else {
    if (!said.some((s) => namesRecipient(s, contact.alias))) return fail(NO_RECIPIENT_TEXT);
    const twins = await c.db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, c.userId), eq(contacts.alias, contact.alias)));
    if (twins.length > 1 && !said.some((s) => s.includes(idSuffix(contact.id)))) return fail(`「${contact.alias}」이 둘이라 보내지 않았다. 사용자에게 뒤 4자(${twins.map((t) => idSuffix(t.id)).join(', ')}) 중 어느 쪽인지 되묻는다.`);
  }
  if (input.followsErrandId) {
    const found = UUID.test(input.followsErrandId) ? await readableErrand(c.db, c.userId, input.followsErrandId) : null;
    if (!found || found.errand.state !== 'closed' || found.otherId !== contact.peerUserId) return fail('followsErrandId 는 이 사람과 끝난 용건의 id 다. 고쳐서 다시 부르거나 빼고 부른다.');
  }
  const ok = { call, ok: true, text: JSON.stringify({ ok: true, to: name, note: '말을 전하기 시작했다. 답은 말풍선으로 오며 아직 알 수 없다.' }), fallback: tellsOnly(c.said) ? `${name}님 피클에게 전할게요.` : `${name}님 피클에게 물어볼게요.` };
  /** 이 차례에 같은 말로 이미 연 용건. */
  const opening = async (quote: string) =>
    (await c.db
      .select({ id: peerErrands.id })
      .from(peerErrands)
      .where(and(eq(peerErrands.requesterId, c.userId), eq(peerErrands.responderId, contact.peerUserId), eq(peerErrands.quote, quote), gte(peerErrands.createdAt, c.saidAt)))).length > 0;
  if (await opening(input.quote)) return ok;
  const { kept, removed } = await withoutNever(c, input.quote, await neverTexts(c.db, c.userId, contact.peerUserId));
  if (!kept) return fail(`말하지 않는 것에 있는 내용뿐이라 보내지 않았다. 그렇게 알린다.`);
  if (removed && (await opening(kept))) return ok;
  const opened = await openErrand(c.peer, { requesterId: c.userId, responderId: contact.peerUserId, quote: kept, ...(input.followsErrandId ? { followsErrandId: input.followsErrandId } : {}) });
  if (opened.ok) return removed ? { ...ok, text: JSON.stringify({ ok: true, to: name, note: `말하지 않는 것은 빼고 전하기 시작했다. ${LEFT_OUT}` }), fallback: `말하지 않는 것은 빼고 ${name}님 피클에게 전할게요.` } : ok;
  if (opened.reason === 'not_contact') return fail(REFUSALS.not_contact);
  return refused(c, call, { id: contact.id, alias: name }, opened.reason);
}

/** 한도로 열지 못한 것은 서버가 알린다: 모델이 무엇이라 답하든 주인이 까닭을 안다(명세 05 §5). */
async function refused(c: PeerToolContext, call: AgentCall, contact: { id: string; alias: string }, reason: OpenRefusal): Promise<PeerResult> {
  const notice = await c.db.transaction((tx) =>
    postMessageTx(tx, { userId: c.userId, role: 'pickle', kind: 'text', body: { text: LIMIT_NOTICES[reason](contact.alias) }, clientId: `limit:${c.messageId}:${contact.id}` }),
  );
  if (notice.env) await publishEnvelope(c.redis, c.userId, notice.env);
  return { call, ok: false, noticed: true, text: `${REFUSALS[reason]}\n${NOTICE_SENT_TEXT}` };
}

async function cancel(c: PeerToolContext, call: AgentCall): Promise<PeerResult> {
  const fail = (text: string): PeerResult => ({ call, ok: false, text });
  const input = parseCancelErrandInput(call.input);
  if (!input.ok) return fail(input.error);
  if (!c.said.includes(input.quote)) return fail(QUOTE_MISMATCH_TEXT);
  const [e] = UUID.test(input.errandId) ? await c.db.select({ id: peerErrands.id }).from(peerErrands).where(and(eq(peerErrands.id, input.errandId), eq(peerErrands.requesterId, c.userId), inArray(peerErrands.state, ['held', 'active', 'waiting_owner']))) : [];
  if (!e || !c.peer || (await cancelErrand(c.peer, c.userId, e.id)).result !== 'ok') return fail('진행 중인 용건이 아니라 그만둘 것이 없다.');
  return { call, ok: true, text: JSON.stringify({ ok: true }), fallback: '그만뒀어요.' };
}

/** 상대의 말은 읽는 모델만 보고, 답은 사용자에게만 가는 바깥 말풍선이다. */
async function read(c: PeerToolContext, call: AgentCall): Promise<PeerResult> {
  const fail = (text: string): PeerResult => ({ call, ok: false, text });
  const input = parseReadErrandInput(call.input);
  if (!input.ok) return fail(input.error);
  if (!c.said.includes(input.quote)) return fail(QUOTE_MISMATCH_TEXT);
  const [e] = UUID.test(input.errandId) ? await c.db.select().from(peerErrands).where(eq(peerErrands.id, input.errandId)) : [];
  if (!e || (e.requesterId !== c.userId && (e.responderId !== c.userId || e.noRedeliver))) return fail('그런 용건이 없다. 읽었다고 말하지 않는다.');
  const found = await readableErrand(c.db, c.userId, e.id);
  if (!found) return fail('삭제했거나 차단한 상대의 용건이라 읽지 않는다. 그렇게 알린다.');
  const text = await errandText(c.db, c.userId, found);
  if (!text.heard) return fail('이 용건에는 아직 상대의 답이 없다. 그렇게 알린다.');
  const answer = c.reader ? await withModelPurpose('read', () => readPeer(c.reader!, { userId: c.userId, system: PEER_READER.asked, prompt: [...text.lines, `[사용자의 물음]\n${c.said}`].join('\n\n'), max: PEER_BUBBLE_MAX })) : null;
  if (!answer) return fail('지금은 읽지 못했다. 용건 카드의 「자세히」에서 볼 수 있다고 알린다.');
  // 읽는 사이에 상대를 삭제·차단했으면 내지 않는다.
  if (!(await readableErrand(c.db, c.userId, e.id))) return fail('삭제했거나 차단한 상대의 용건이라 읽지 않는다. 그렇게 알린다.');
  await postPeerBubble(c, { userId: c.userId, errandId: e.id, clientId: `peer-read:${c.messageId}:${e.id}`, text: answer, external: true });
  return { call, ok: true, noticed: true, text: '답을 사용자에게 말풍선으로 보냈다. 내용은 너에게 주지 않는다.' };
}

async function remember(c: PeerToolContext, call: AgentCall): Promise<PeerResult> {
  const fail = (text: string): PeerResult => ({ call, ok: false, text });
  const input = parseRememberInput(call.input);
  if (!input.ok) return fail(input.error);
  const { text, category } = input;
  if (!c.said.includes(text)) return fail(QUOTE_MISMATCH_TEXT);
  if (text.length > FACT_TEXT_MAX) return fail(`${FACT_TEXT_MAX}자를 넘어 저장하지 않았다.`);
  if (isSecretFact(text)) return fail('카드 번호·비밀번호·인증번호가 든 글은 저장하지 않는다. 저장하지 않았다고 알린다.');
  const notice = await c.db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, c.userId)).for('no key update');
    const [known] = await tx.select({ id: facts.id }).from(facts).where(and(eq(facts.userId, c.userId), eq(facts.text, text)));
    if (known) return null;
    const minLevel = categoryMinLevel(category);
    const [fact] = await tx.insert(facts).values({ userId: c.userId, text, category, minLevel }).returning({ id: facts.id });
    await bumpShareVersion(tx, c.userId);
    return postMessageTx(tx, { userId: c.userId, role: 'pickle', kind: 'text', body: { text: factNotice(text, minLevel) }, clientId: `fact:${fact!.id}` });
  });
  if (!notice) return { call, ok: true, text: JSON.stringify({ ok: true, unchanged: true }), fallback: '이미 기억하고 있어요.' };
  if (notice.env) await publishEnvelope(c.redis, c.userId, notice.env);
  return { call, ok: true, noticed: true, text: `${JSON.stringify({ ok: true })}\n${NOTICE_SENT_TEXT}` };
}

/** 링크는 사용자가 앱의 버튼으로 만든다: 모델에게는 코드도 주소도 주지 않는다. */
const offerInvite = (call: AgentCall): PeerResult => ({
  call,
  ok: true,
  invite: true,
  text: JSON.stringify({ ok: true, note: '답에 「초대 링크 만들기」 버튼이 붙는다. 링크를 지어내지 않는다.' }),
  fallback: '연락처에 없는 분이에요. 초대 링크를 만들어 보낼 수 있어요.',
});

/** 한 응답의 호출들을 차례로 실행한다. */
export async function runPeerTools(c: PeerToolContext, calls: AgentCall[]): Promise<PeerResult[]> {
  const out: PeerResult[] = [];
  for (const call of calls) {
    if (call.name === TALK_TO_CONTACT) out.push(await talk(c, call));
    else if (call.name === CANCEL_ERRAND) out.push(await cancel(c, call));
    else if (call.name === REMEMBER_FACT) out.push(await remember(c, call));
    else if (call.name === OFFER_INVITE) out.push(offerInvite(call));
    else if (call.name === ALLOW_THIS_TIME) out.push(await allow(c, call));
    else if (call.name === READ_ERRAND) out.push(await read(c, call));
  }
  return out;
}
