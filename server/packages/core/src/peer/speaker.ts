/**
 * 말하는 쪽(명세 05 §6·§9). 차례마다 DB 에서 문맥을 다시 만들고, 그 피클 주인의 모델 길로 부르고, 상대에게 가는 글은 검사를 거친다.
 * 컴퓨터·비밀 보관 의존은 받지 않는다. 용건의 상태는 바꾸지 않는다(부르는 쪽이 `commitTurn` 한다).
 */
import { and, asc, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  buildPeerContext,
  checkOutbound,
  DEFAULT_PROVIDER,
  describeFailure,
  allowedByNote,
  hitsNever,
  material,
  parseReadConnected,
  peerToolSet,
  pickRouter,
  runAgentStep,
  type AgentStep,
  type ModelRouter,
  type PeerContextInput,
  type ConnectedKind,
} from '@pickle/agent';
import { connections, contacts, facts, peerErrands, peerMessages, peerProposals, peerQuestions, pickles, users, type Db } from '@pickle/db';
import { neverTexts, postMessageTx, publishEnvelope, type OutboundGuard, type Speaker, type SpeakerAction, type TurnToken } from '@pickle/events';
import {
  asksForSecret,
  categoryMinLevel,
  levelAtLeast,
  formatStartsAt,
  maskCardNumbers,
  MEMO_MAX,
  parsePlace,
  parseStartsAt,
  ROW_LABEL_MAX,
  ROW_VALUE_MAX,
  ROWS_MAX,
  SAY_MAX,
} from '@pickle/protocol';
import type { PeerWhere } from '../travel/where.js';
import { peerMemories } from './memories.js';
import type { ConnectedRead } from '../connect/read.js';
import type { PeerApp, PeerApps } from '../mcp/peer.js';
import { isPhoneShared } from '../connect/phoneData.js';
import { hasCalendarDevice } from '@pickle/events';
import type { PeerContacts } from './phoneContacts.js';

/** 검사에 두 번 막혔을 때 주인에게 묻는 고정 문구. */
export const BLOCKED_QUESTION = '상대에게 보낼 말을 정하지 못했어요. 어떻게 답할까요?';
/** 주인의 답이 말하지 않는 목록에 걸렸을 때의 안내. */
export const WITHHELD_NOTICE = '말하지 않는 목록에 있어 보내지 않았어요';

/** 차례 하나의 모델 호출 수(§9). 검사도 그만큼이다. */
const ATTEMPTS = 2;
/** 차례 하나에 연결 앱을 읽는 수. */
const READS_MAX = 2;
const TURN_MS = 60_000;
const MAX_OUTPUT_TOKENS = 4_000;

export interface SpeakerDeps {
  db: Db;
  redis: Redis;
  router: ModelRouter;
  /** 없으면 [createOutboundGuard]. */
  guard?: OutboundGuard;
  /** 공개 범위에 따르는 연결 앱 읽기(명세 21 §4). 없으면 도구를 주지 않는다. */
  connected?: {
    /** 개인 정보를 보낼 수 있는 모델 공급자. */
    providers: readonly string[];
    read(userId: string, args: ConnectedRead): Promise<string[]>;
    contacts?: PeerContacts;
    apps?: PeerApps;
    /** 지금 있는 곳의 이름(명세 21 §16.29). */
    where?: PeerWhere;
  };
  log?: (line: string) => void;
}

/** 말하지 않는 것에 위치 이야기가 있으면 어느 수준에서도 읽지 않는다. */
const PLACE_WORDS = /위치|주소|있는 곳|어디|location|address|where|位置|現在地|住所|地址|konum|adres/i;
const EXACT_PLACE = '지금 있는 정확한 위치와 주소';

export function createOutboundGuard(router: ModelRouter): OutboundGuard {
  return { check: ({ userId, ...input }) => checkOutbound(pickRouter(router, userId).router, input) };
}

/** 도구 입력을 용건 서비스가 받는 꼴로 읽는다. 서비스가 거절할 값이면 null. */
export function parsePeerCall(step: Pick<AgentStep, 'calls' | 'truncated'>, turn: Pick<TurnToken, 'allowed'>, now: Date): Exclude<SpeakerAction, { kind: 'failed' }> | null {
  const [call, ...rest] = step.calls;
  if (!call || rest.length || step.truncated || !(turn.allowed as string[]).includes(call.name)) return null;
  const input = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  switch (call.name) {
    case 'reply': {
      const text = str(input.text);
      return text && text.length <= SAY_MAX ? { kind: 'reply', text, ...(input.close === true ? { close: true } : {}) } : null;
    }
    case 'ask_owner': {
      const question = str(input.question);
      return question && question.length <= SAY_MAX && !asksForSecret(question) ? { kind: 'ask_owner', question } : null;
    }
    case 'propose': {
      const startsAt = str(input.startsAt);
      const place = str(input.place);
      const memo = str(input.memo);
      if (!parseStartsAt(startsAt, now)) return null;
      if (place && (parsePlace(place) === null || maskCardNumbers(place) !== place)) return null;
      if (memo.length > MEMO_MAX || asksForSecret(memo)) return null;
      return { kind: 'propose', startsAt, ...(place ? { place } : {}), ...(memo ? { memo: maskCardNumbers(memo) } : {}) };
    }
    case 'request_owner_action': {
      const raw = Array.isArray(input.rows) ? (input.rows as Array<{ label?: unknown; value?: unknown } | null>) : [];
      const rows = raw.map((r) => ({ label: str(r?.label), value: maskCardNumbers(str(r?.value)) }));
      const bad = (r: { label: string; value: string }) =>
        !r.label || !r.value || r.label.length > ROW_LABEL_MAX || r.value.length > ROW_VALUE_MAX || asksForSecret(r.label) || asksForSecret(r.value);
      return rows.length >= 1 && rows.length <= ROWS_MAX && !rows.some(bad) ? { kind: 'request_owner_action', rows } : null;
    }
    default:
      return null;
  }
}

/** 상대에게 가는 글. 주인만 보는 것은 빈 글이다. */
function outbound(action: SpeakerAction): string {
  if (action.kind === 'reply') return action.text;
  if (action.kind === 'propose') return [action.place, action.memo].filter(Boolean).join('\n');
  if (action.kind === 'request_owner_action') return action.rows.map((r) => `${r.label}: ${r.value}`).join('\n');
  return '';
}

/** 주인의 답이 목록에 걸리면 「답하지 않기」로 바꾸고 주인에게 한 번 알린다. */
async function withhold(deps: SpeakerDeps, userId: string, questionId: string): Promise<void> {
  const env = await deps.db.transaction(async (tx) => {
    const changed = await tx
      .update(peerQuestions)
      .set({ status: 'declined' })
      .where(and(eq(peerQuestions.id, questionId), eq(peerQuestions.status, 'answered')))
      .returning({ id: peerQuestions.id });
    if (!changed.length) return null;
    return (await postMessageTx(tx, { userId, role: 'pickle', kind: 'text', body: { text: WITHHELD_NOTICE }, clientId: `peer-withheld:${questionId}` })).env;
  });
  if (env) await publishEnvelope(deps.redis, userId, env);
}

/** 이번 차례의 문맥에 들어갈 값(§6 표). 연락처가 없으면 null. */
async function loadContext(deps: SpeakerDeps, turn: TurnToken, now: Date): Promise<(PeerContextInput & { shared: PeerApp[]; located: boolean }) | null> {
  const { db } = deps;
  const { errandId, userId, peerId, side } = turn;
  const [contact] = await db.select().from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, peerId)));
  const [errand] = await db.select({ quote: peerErrands.quote, allowQuote: peerErrands.allowQuote, follows: peerErrands.followsErrandId }).from(peerErrands).where(eq(peerErrands.id, errandId));
  if (!contact || !errand) return null;
  const [owner] = await db.select({ name: users.name, pickleName: pickles.name }).from(users).leftJoin(pickles, eq(pickles.userId, users.id)).where(eq(users.id, userId));
  // 말을 듣는 쪽이 사는 나라.
  const [hearer] = await db.select({ country: users.country }).from(users).where(eq(users.id, peerId));
  const never = await neverTexts(db, userId, peerId);
  const known = await db.select({ text: facts.text, minLevel: facts.minLevel }).from(facts).where(eq(facts.userId, userId)).orderBy(asc(facts.createdAt));
  const messages = await db.select({ senderId: peerMessages.senderId, text: peerMessages.text }).from(peerMessages).where(eq(peerMessages.errandId, errandId)).orderBy(asc(peerMessages.n));
  const earlier =
    side === 'requester' && errand.follows
      ? await db.select({ senderId: peerMessages.senderId, text: peerMessages.text }).from(peerMessages).where(eq(peerMessages.errandId, errand.follows)).orderBy(asc(peerMessages.n))
      : [];
  const questions = await db
    .select()
    .from(peerQuestions)
    .where(and(eq(peerQuestions.errandId, errandId), eq(peerQuestions.userId, userId)))
    .orderBy(asc(peerQuestions.createdAt));
  const answers: PeerContextInput['answers'] = [];
  for (const q of questions) {
    if (q.status === 'answered' && hitsNever(q.answer ?? '', never)) {
      await withhold(deps, userId, q.id);
      answers.push({ question: q.question, answer: null });
    } else if (q.status === 'answered' || q.status === 'declined') {
      answers.push({ question: q.question, answer: q.status === 'answered' ? q.answer : null });
    }
  }
  const proposals = await db.select().from(peerProposals).where(eq(peerProposals.errandId, errandId)).orderBy(asc(peerProposals.version));
  const rejections = proposals
    .filter((p) => p.status === 'rejected' && (side === 'requester' ? p.requesterAnswer : p.responderAnswer) === 'reject')
    .map((p) => ({ what: p.startsAt ? `${formatStartsAt(p.startsAt)}${p.place ? ` · ${p.place}` : ''} 약속` : '부탁', text: p.rejectText }));
  const shared = deps.connected
    ? await db.select({ mail: connections.mailOn, calendar: connections.calendarOn }).from(connections).where(and(eq(connections.userId, userId), eq(connections.status, 'connected'), eq(connections.peerShare, 'by_level')))
    : [];
  const phoneCalendar = !!deps.connected && (await isPhoneShared(db, userId, 'calendar')) && (await hasCalendarDevice(db, userId));
  const everything = [...known, ...(await peerMemories(db, userId, now))];
  // 대략의 장소는 전부 공유하는 사이나 당부에 적은 사이에만 읽는다. 처음 보는 사이에는 읽지 않는다.
  const own = pickRouter(deps.router, userId).router.providerFor?.(userId) ?? DEFAULT_PROVIDER;
  const mayPlace = contact.level !== 'stranger' && (contact.level === 'all' || !!contact.note) && !never.some((n) => PLACE_WORDS.test(n));
  const where = mayPlace && deps.connected?.providers.includes(own) ? deps.connected.where : undefined;
  const area = await where?.(userId, 'area');
  if (area) everything.push({ text: `지금 있는 곳(현재 위치): ${area} 근처`, minLevel: 'all' });
  // 단계 밖이어도 당부에 분명히 말해도 된다고 적은 것은 말한다(명세 21 §16.15).
  const outside = everything.filter((f) => !levelAtLeast(contact.level, f.minLevel) && !hitsNever(f.text, never)).map((f) => f.text);
  // 메일·휴대폰 연락처·더한 앱은 가장 좁은 분류, 일정 내용은 일정 분류의 단계를 따른다. 처음 보는 사이에는 말하지 않는다.
  const contactsShared = (await deps.connected?.contacts?.shared(userId)) ?? false;
  const sharedApps = (await deps.connected?.apps?.list(userId)) ?? [];
  const met = contact.level !== 'stranger';
  const apps = met
    ? [
        ...(['mail', 'calendar'] as const).filter((k) => shared.some((c) => c[k]) || (k === 'calendar' && phoneCalendar)).map((k) => ({ key: k, category: k === 'mail' ? ('other' as const) : ('schedule' as const), label: k === 'mail' ? '연결한 메일의 내용' : '연결한 일정의 내용' })),
        ...(contactsShared ? [{ key: 'contacts' as const, category: 'other' as const, label: '휴대폰 연락처의 내용' }] : []),
        ...sharedApps.map((a) => ({ key: a, category: a.category ?? ('other' as const), label: `연결한 앱 「${a.name}」의 내용` })),
      ]
    : [];
  const byLevel = apps.filter((a) => levelAtLeast(contact.level, categoryMinLevel(a.category)));
  const closed = apps.filter((a) => !byLevel.includes(a));
  const permitted = await allowedByNote(pickRouter(deps.router, userId).router, { note: contact.note, items: [...outside, ...closed.map((a) => a.label), ...(area && contact.note ? [EXACT_PLACE] : [])] }, AbortSignal.timeout(deps.router.patience?.turnMs ?? TURN_MS));
  // 정확한 위치나 주소는 당부에 분명히 허락했을 때만 읽는다.
  const address = permitted.includes(EXACT_PLACE) ? await where?.(userId, 'address') : null;
  if (address) {
    const text = `지금 있는 정확한 위치(주소): ${address}`;
    everything.push({ text, minLevel: 'all' });
    permitted.push(text);
  }
  const usable = apps.filter((a) => byLevel.includes(a) || permitted.includes(a.label)).map((a) => a.key);
  const connected: ConnectedKind[] = usable.filter((k) => typeof k === 'string');
  if (apps.some((a) => a.key === 'calendar') && !connected.includes('calendar') && levelAtLeast(contact.level, 'acquaintance')) connected.push('availability');
  return {
    country: hearer?.country,
    located: !!area,
    connected,
    shared: usable.filter((k) => typeof k !== 'string'),
    ownerName: owner?.name ?? '주인',
    pickleName: owner?.pickleName ?? '피클',
    alias: contact.alias,
    level: contact.level,
    note: contact.note,
    never,
    facts: everything,
    permitted,
    quote: side === 'requester' ? errand.quote : null,
    allow: side === 'requester' ? errand.allowQuote : null,
    earlier: earlier.map((m) => ({ mine: m.senderId === userId, text: m.text })),
    messages: messages.map((m) => ({ mine: m.senderId === userId, text: m.text })),
    answers,
    rejections,
    allowed: turn.allowed,
  };
}

export function createSpeaker(deps: SpeakerDeps): Speaker {
  const guard = deps.guard ?? createOutboundGuard(deps.router);
  const log = deps.log ?? console.log;

  async function speak(turn: TurnToken, now: Date): Promise<SpeakerAction> {
    const context = await loadContext(deps, turn, now);
    if (!context) return { kind: 'failed' };
    let router = pickRouter(deps.router, turn.userId).router;
    // 연결 앱의 글은 개인 정보를 보낼 수 있는 공급자에게만 간다.
    const own = router.providerFor?.(turn.userId) ?? DEFAULT_PROVIDER;
    const readable = deps.connected?.providers.includes(own) ? (context.connected ?? []) : [];
    const shared = deps.connected?.providers.includes(own) ? context.shared : [];
    const appTools = shared.flatMap((a) => a.tools);
    if (readable.length || appTools.length || context.located) router = router.use?.(own, turn.userId, { noOverflow: true }) ?? router;
    const reads: string[] = [];
    /** 앱마다 읽은 글. 그 앱에 보낼 인자는 주인의 말과 여기서 옮긴 것만 된다. */
    const fromApp = new Map<PeerApp, string[]>();
    const { system, messages } = buildPeerContext({ ...context, connected: readable, apps: shared.map((a) => a.name) });
    const abortSignal = AbortSignal.timeout(router.patience?.turnMs ?? TURN_MS);
    const owner = [context.quote, context.allow, ...context.answers.map((a) => a.answer), ...context.rejections.map((r) => r.text)].filter((s): s is string => !!s);

    const retries: string[] = [];
    let blocked = false;
    for (let i = 0; i < ATTEMPTS; i++) {
      const read = reads.length < READS_MAX ? readable : [];
      const step = await runAgentStep({
        router,
        system,
        messages: [...messages, ...[...reads, ...retries].map((content) => ({ role: 'user' as const, content }))],
        tools: peerToolSet(turn.allowed, read, reads.length < READS_MAX ? appTools : []),
        now,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        abortSignal,
      });
      const wanted = parseReadConnected(step.calls, read);
      if (wanted) {
        const only = wanted.kind === 'availability' && !levelAtLeast(context.level, 'close') ? { only: 'at' as const } : {};
        reads.push(`[연결한 앱에서 읽은 것]\n${await readConnected(turn.userId, { ...wanted, ...only }, context.never)}`);
        // 읽기는 다시 만든 횟수로 세지 않는다.
        i--;
        continue;
      }
      const app = reads.length < READS_MAX ? step.calls.find((c) => appTools.some((t) => t.name === c.name)) : undefined;
      if (app) {
        const from = shared.find((a) => a.tools.some((t) => t.name === app.name))!;
        const got = await readApp(turn.userId, app, [...owner, ...(fromApp.get(from) ?? [])], context.never);
        fromApp.set(from, [...(fromApp.get(from) ?? []), got]);
        reads.push(`[연결한 앱에서 읽은 것]\n${got}`);
        i--;
        continue;
      }
      const action = parsePeerCall(step, turn, now);
      blocked = false;
      if (!action) {
        retries.push('[다시] 도구 하나를 한 번만, 값의 꼴을 지켜 부릅니다.');
        continue;
      }
      const text = outbound(action);
      if (!text) return action;
      const verdict = await guard.check({ userId: turn.userId, text, never: context.never, note: context.note, owner });
      if (verdict.ok) return action.kind === 'reply' ? { ...action, text: verdict.text } : action;
      // 약속·부탁은 주인이 카드에서 승인해야 하므로 「수락」 판정은 보지 않는다.
      if (verdict.reason === 'commit' && action.kind !== 'reply') return action;
      blocked = true;
      retries.push(`[다시] 검사에서 막혔습니다(까닭: ${verdict.reason}). 다른 내용으로 다시 만듭니다.`);
    }
    return blocked && turn.allowed.includes('ask_owner') ? { kind: 'ask_owner', question: BLOCKED_QUESTION } : { kind: 'failed' };
  }

  async function readConnected(userId: string, args: ConnectedRead, never: string[]): Promise<string> {
    try {
      const found = args.kind === 'contacts' ? await deps.connected!.contacts!.find(userId, args.query ?? '') : await deps.connected!.read(userId, args);
      const lines = found.filter((l) => !hitsNever(l, never));
      return lines.length ? lines.map(material).join('\n') : '(찾은 것이 없습니다)';
    } catch (e) {
      log(JSON.stringify({ level: 'warn', event: 'peer_read_failed', ...describeFailure(e) }));
      return '(읽지 못했습니다)';
    }
  }

  async function readApp(userId: string, call: { name: string; input: unknown }, sources: string[], never: string[]): Promise<string> {
    try {
      const text = await deps.connected!.apps!.call(userId, call.name, call.input, sources);
      if (text === null) return '(이 대화에서는 읽을 수 없습니다)';
      const lines = text.split('\n').filter((l) => !hitsNever(l, never));
      return lines.length ? lines.map(material).join('\n') : '(찾은 것이 없습니다)';
    } catch (e) {
      log(JSON.stringify({ level: 'warn', event: 'peer_read_failed', ...describeFailure(e) }));
      return '(읽지 못했습니다)';
    }
  }

  return {
    async speak(turn, now) {
      try {
        return await speak(turn, now);
      } catch (e) {
        // 글·목록은 기록하지 않는다.
        log(JSON.stringify({ level: 'error', event: 'peer_speak_failed', errandId: turn.errandId, ...describeFailure(e) }));
        return { kind: 'failed' };
      }
    },
  };
}
