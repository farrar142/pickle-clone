// change_mail 도구와 메일 바꾸기 카드, 승인한 것 하기(connect.mail_change)(명세 21 §7).
// 대상은 서버가 찾고, 메일 글과 대상 식별자는 일하는 모델에 주지 않는다. 카드 없이 한 일은 「되돌리기」 카드를 남긴다.
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { cards, connections, pendingActions } from '@pickle/db';
import { CHANGE_MAIL, changeMailToolSet, type AgentCall } from '@pickle/agent';
import { insertCard, patchCardTx, postMessage, publishEnvelope, type Envelope } from '@pickle/events';
import { actionModes, instantOf, MAIL_ACTIONS, MAIL_CHANGE_CARD_REF, wallTime, type MailAction, type MailChangeCardState, type PatchOp, type PendingActionState } from '@pickle/protocol';
import type { FeatureDeps, WorkerFeature } from '@pickle/core/base/feature.js';
import { outsideLine } from '@pickle/core/connect/mask.js';
import { offerConnectCard } from '@pickle/core/connect/reconnect.js';
import { ConnectionClosed } from '@pickle/core/connect/google.js';
import { DISCONNECTED_TEXT, LOCKED_TEXT, RECONNECT_TEXT, RETRY_APPROVED_MS, saidForTask, saidRecently } from './addEvent.js';
import { NOT_QUOTED_TEXT, oneLine, quoted, timeZoneOf, type Made } from './calendarCard.js';
import { EXPIRED_TEXT, saidNow, UNDO_FAILED_TEXT, UNDO_LABEL, UNDONE_TEXT, type LatestSaid, type Outcome } from './calendarRun.js';
import { agreesOnWhen, searchInQuote } from './evidence.js';
import { NAVER_ONLY_TEXT } from './naver.js';
import { mailConnections, openMailSink, openMailSource, type MailConnection as Connection } from './sources.js';

/** 목록 카드 한 장의 최대 통수. */
const ITEMS_MAX = 50;
const CALLS_MAX = 3;
const LABEL_MAX = 50;
const CARD_TTL_MS = 24 * 3600_000;
const PAYLOAD_TTL_MS = 30 * 24 * 3600_000;
const DAY = 24 * 3600_000;

const FAILED_TEXT = '하지 못했어요';
const ALREADY_TEXT = '이미 그렇게 돼 있어요.';
const RETRY_LABEL = '다시 하기';
export const NOT_FOUND_TEXT = '그런 메일을 찾지 못했어요.';
export const NO_PERMISSION_CARD = { title: '메일을 보내려면 권한이 더 필요해요', body: '같은 구글 계정으로 다시 동의하면 돼요.', buttonLabel: '다시 동의' };

/** 동작마다 카드의 물음·단추, 한 뒤의 제목, 반대 동작. `{n}` 은 통수다. */
const WORDS: Record<MailAction, { ask: (n: number) => string; approve: string; done: (n: number) => string; reverse: MailAction | 'label_delete' }> = {
  archive: { ask: (n) => `메일 ${n}통을 보관할까요?`, approve: '보관하기', done: (n) => `메일 ${n}통을 보관했어요`, reverse: 'unarchive' },
  unarchive: { ask: (n) => `메일 ${n}통을 받은 편지함으로 옮길까요?`, approve: '옮기기', done: (n) => `메일 ${n}통을 받은 편지함으로 옮겼어요`, reverse: 'archive' },
  label_add: { ask: (n) => `메일 ${n}통에 라벨을 붙일까요?`, approve: '라벨 붙이기', done: (n) => `메일 ${n}통에 라벨을 붙였어요`, reverse: 'label_remove' },
  label_remove: { ask: (n) => `메일 ${n}통의 라벨을 뗄까요?`, approve: '라벨 떼기', done: (n) => `메일 ${n}통의 라벨을 뗐어요`, reverse: 'label_add' },
  label_create: { ask: () => '라벨을 만들까요?', approve: '라벨 만들기', done: () => '라벨을 만들었어요', reverse: 'label_delete' },
  read: { ask: (n) => `메일 ${n}통을 읽음으로 표시할까요?`, approve: '읽음으로 표시', done: (n) => `메일 ${n}통을 읽음으로 표시했어요`, reverse: 'unread' },
  unread: { ask: (n) => `메일 ${n}통을 안 읽음으로 표시할까요?`, approve: '안 읽음으로 표시', done: (n) => `메일 ${n}통을 안 읽음으로 표시했어요`, reverse: 'read' },
  star: { ask: (n) => `메일 ${n}통에 별표를 붙일까요?`, approve: '별표 붙이기', done: (n) => `메일 ${n}통에 별표를 붙였어요`, reverse: 'unstar' },
  unstar: { ask: (n) => `메일 ${n}통의 별표를 뗄까요?`, approve: '별표 떼기', done: (n) => `메일 ${n}통의 별표를 뗐어요`, reverse: 'star' },
  important: { ask: (n) => `메일 ${n}통을 중요로 표시할까요?`, approve: '중요로 표시', done: (n) => `메일 ${n}통을 중요로 표시했어요`, reverse: 'unimportant' },
  unimportant: { ask: (n) => `메일 ${n}통의 중요 표시를 뗄까요?`, approve: '중요 표시 떼기', done: (n) => `메일 ${n}통의 중요 표시를 뗐어요`, reverse: 'important' },
  trash: { ask: (n) => `메일 ${n}통을 휴지통으로 옮길까요?`, approve: '휴지통으로 옮기기', done: (n) => `메일 ${n}통을 휴지통으로 옮겼어요`, reverse: 'untrash' },
  untrash: { ask: (n) => `메일 ${n}통을 휴지통에서 꺼낼까요?`, approve: '꺼내기', done: (n) => `메일 ${n}통을 휴지통에서 꺼냈어요`, reverse: 'trash' },
};
const LABEL_ACTIONS: ReadonlySet<string> = new Set(['label_add', 'label_remove', 'label_create', 'label_delete']);

export interface MailItem {
  key: string;
  id: string;
  from: string;
  subject: string;
  when: string;
}

/** `mail_change` 카드 행의 payload. 끊으면 비운다. */
export interface MailChangePayload {
  connectionId: string;
  action: MailAction | 'label_delete';
  label: string | null;
  items: MailItem[];
  /** 받은 편지함에도 되돌려 놓을 것(휴지통에서 되돌릴 때). */
  inbox?: string[];
  /** 휴지통에 보내기 전의 폴더. 원래 폴더를 알려 주는 업체만. */
  from?: Record<string, string>;
  undo?: true;
  /** 사용자가 뺀 줄의 `key`. api 가 승인하며 적는다. */
  exclude?: string[];
  approvedAt?: string;
}

const GUIDE = [
  '메일을 보관·라벨·읽음·별표·중요 표시·휴지통으로 바꾸는 것은 change_mail 을 부른다. 이 도구에 ask_permission 을 따로 부르지 않는다. 어느 메일인지 모르면 되묻는다. 보낸이·제목 낱말·날짜는 사용자의 말에 있는 것만 싣는다. 영구 삭제는 못 한다(휴지통까지다).',
  '도구 결과가 「했다」면 했다고, 「카드를 올렸다」면 단추를 눌러야 된다고, 「못 했다」면 못 했다고만 말한다. 결과가 말하지 않은 것을 했다고 하지 않는다.',
  '「되돌려」라고 하면 결과 카드의 「되돌리기」 단추를 누르라고 말한다. 메일 동작을 「묻지 마」「먼저 물어봐」처럼 바꿔 달라면 open_screen 으로 연결 화면을 연다.',
].join('\n');

interface Terms {
  from?: string;
  subject?: string;
  after?: string;
  before?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function termsOf(input: unknown): Terms {
  const i = (input ?? {}) as Record<string, unknown>;
  const date = (v: unknown) => (typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
  const from = oneLine(i.from, 100) || undefined;
  const subject = oneLine(i.subject, 100) || undefined;
  const after = date(i.after);
  const before = date(i.before);
  return { ...(from ? { from } : {}), ...(subject ? { subject } : {}), ...(after ? { after } : {}), ...(before ? { before } : {}) };
}

interface Found {
  connection: Connection;
  items: MailItem[];
  /** 메일의 시각(사용자 시간대의 벽시계). 근거 검사에만 쓴다. */
  walls: string[];
}

async function search(deps: FeatureDeps, userId: string, from: Connection[], action: MailAction, terms: Terms, timeZone: string): Promise<{ found: Found[]; more: boolean }> {
  const start = (date: string) => instantOf(new Date(`${date}T00:00:00Z`), timeZone);
  const found: Found[] = [];
  let room = ITEMS_MAX;
  let more = false;
  for (const connection of from) {
    const source = await openMailSource(deps, { userId, connectionId: connection.id, context: '메일 바꾸기 대상 찾기' });
    try {
      const ids = await source.list({
        box: action === 'untrash' ? 'trash' : 'all',
        ...(terms.from ? { from: terms.from } : {}),
        ...(terms.subject ? { subject: terms.subject } : {}),
        ...(terms.after ? { since: start(terms.after) } : {}),
        ...(terms.before ? { until: new Date(start(terms.before).getTime() + DAY) } : {}),
        limit: room + 1,
      });
      if (ids.length > room) more = true;
      const mails = await source.summaries(ids.slice(0, room));
      if (mails.length === 0) continue;
      room -= mails.length;
      const walls = mails.map((m) => wallTime(m.date, timeZone).toISOString().slice(0, 16));
      found.push({
        connection,
        walls,
        items: mails.map((m, n) => ({
          key: `${found.length}-${n}`,
          id: m.id,
          from: outsideLine(m.from, 60),
          subject: outsideLine(m.subject, 100),
          when: `${Number(walls[n]!.slice(5, 7))}/${Number(walls[n]!.slice(8, 10))} ${walls[n]!.slice(11)}`,
        })),
      });
    } finally {
      await source.close();
    }
  }
  return { found, more };
}

/** 검색 말이 모두 이번 말에 있고, 말한 날짜·시각이 찾은 메일과 맞는가. */
function backed(deps: FeatureDeps, quote: string, said: string, terms: Terms, label: string | null, wall: string | null, timeZone: string): boolean {
  const now = deps.now();
  const words = [terms.from, terms.subject, label].filter(Boolean).join(' ');
  if (words && !searchInQuote(quote, { query: words, date: null }, now, timeZone)) return false;
  if (![terms.after, terms.before].every((date) => !date || searchInQuote(quote, { query: '', date }, now, timeZone))) return false;
  return wall === null || agreesOnWhen(said, [wall], now, timeZone);
}

/** 확인 카드(또는 「되돌리기」 카드) 한 장. 같은 일의 열린 카드가 있으면 더 만들지 않는다. */
async function insertMailCard(
  deps: FeatureDeps,
  o: { userId: string; taskId?: string; payload: MailChangePayload; title: string; approveLabel: string; account: string | null },
): Promise<void> {
  const { payload } = o;
  const same = { connectionId: payload.connectionId, action: payload.action, label: payload.label, items: payload.items.map((i) => ({ id: i.id })) };
  const envs = await deps.db.transaction(async (tx) => {
    const [open] = await tx
      .select({ id: pendingActions.id })
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, o.userId), eq(pendingActions.kind, 'mail_change'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload} @> ${JSON.stringify(same)}::jsonb`, sql`jsonb_array_length(${pendingActions.payload}->'items') = ${payload.items.length}`))
      .limit(1);
    if (open && !payload.undo) return [];
    const [action] = await tx
      .insert(pendingActions)
      .values({ userId: o.userId, kind: 'mail_change', payload, taskId: o.taskId ?? null, expiresAt: new Date(deps.now().getTime() + CARD_TTL_MS) })
      .returning();
    const state: MailChangeCardState = {
      actionId: action!.id,
      version: 0,
      title: o.title,
      items: payload.items.map(({ key, from, subject, when }) => ({ key, from, subject, when })),
      removable: !payload.undo && payload.items.length > 1,
      label: payload.label,
      account: o.account,
      approveLabel: o.approveLabel,
      status: 'open',
      statusText: null,
      ...(payload.undo ? { undo: true } : {}),
    };
    return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: MAIL_CHANGE_CARD_REF, state })).envs;
  });
  // 카드는 이미 남았다. 알리지 못해도 다음에 읽을 때 보인다.
  for (const env of envs) await publishEnvelope(deps.redis, o.userId, env).catch((e: unknown) => console.warn('[worker] 메일 카드 알림 실패', { error: (e as Error).name }));
}

/** 바꾼다. 되돌릴 때는 받은 편지함에 있던 것을 그리로도 돌려놓는다. */
async function apply(deps: FeatureDeps, userId: string, payload: MailChangePayload, context: string) {
  const sink = await openMailSink(deps, { userId, connectionId: payload.connectionId, context });
  const ids = payload.items.filter((i) => !payload.exclude?.includes(i.key)).map((i) => i.id);
  const got = await sink.change(ids, payload.action, payload.label, payload.from);
  const inbox = payload.inbox?.filter((id) => ids.includes(id)) ?? [];
  if (inbox.length) await sink.change(inbox, 'unarchive', null);
  return { ...got, wanted: ids.length };
}

/** 카드 없이 하고 「되돌리기」 카드를 남긴다. */
async function direct(deps: FeatureDeps, userId: string, payload: MailChangePayload & { action: MailAction }, account: string | null): Promise<Made> {
  const words = WORDS[payload.action];
  let got: Awaited<ReturnType<typeof apply>>;
  try {
    got = await apply(deps, userId, payload, '메일 바로 바꾸기');
  } catch (e) {
    console.warn('[worker] 메일 바로 바꾸기 실패', { error: (e as Error).name });
    return { ok: false, text: FAILED_TEXT, say: true };
  }
  const changed = payload.items.filter((i) => got.changed.includes(i.id));
  if (payload.action === 'label_create' ? !got.created : changed.length === 0) return { ok: false, text: ALREADY_TEXT, say: true };
  const back: MailChangePayload = {
    connectionId: payload.connectionId,
    action: words.reverse,
    label: payload.label,
    items: changed,
    ...(payload.action === 'trash' && got.inbox.length ? { inbox: got.inbox } : {}),
    ...(got.from ? { from: got.from } : {}),
    undo: true,
  };
  try {
    await insertMailCard(deps, { userId, payload: back, title: words.done(changed.length), approveLabel: UNDO_LABEL, account });
  } catch (e) {
    // 「되돌리기」를 남기지 못하면 바꾼 것을 도로 돌려놓는다.
    console.warn('[worker] 메일 되돌리기 카드 실패', { error: (e as Error).name });
    await apply(deps, userId, back, '메일 바꾼 것 돌려놓기');
    return { ok: false, text: FAILED_TEXT, say: true };
  }
  return { ok: true, done: true };
}

interface Request {
  userId: string;
  taskId?: string;
  said: string[];
  input: unknown;
  latest?: LatestSaid;
  /** 카드로 올리지 못한 연결 카드를 걸 말. 작업에는 없다. */
  messageId?: string;
}

async function changeOne(deps: FeatureDeps, o: Request): Promise<Made> {
  if (!quoted(o.input, o.said)) return { ok: false, text: NOT_QUOTED_TEXT };
  const input = (o.input ?? {}) as { action?: unknown; label?: unknown; account?: unknown };
  const action = MAIL_ACTIONS.find((a) => a === input.action);
  if (!action) return { ok: false, text: `action 은 ${MAIL_ACTIONS.join('·')} 가운데 하나다.` };
  const label = LABEL_ACTIONS.has(action) ? oneLine(input.label, LABEL_MAX) || null : null;
  if (LABEL_ACTIONS.has(action) && !label) return { ok: false, text: '라벨 이름(label)이 필요하다. 모르면 사용자에게 묻는다.' };
  const terms = termsOf(o.input);
  if (action !== 'label_create' && Object.keys(terms).length === 0) return { ok: false, text: '어느 메일인지 모른다. 보낸이·제목·날짜 가운데 무엇인지 사용자에게 묻는다.' };

  let accounts = await mailConnections(deps, o.userId);
  const linked = accounts.length;
  const wanted = oneLine(input.account, 100).toLowerCase();
  if (wanted) accounts = accounts.filter((c) => c.accountEmail.toLowerCase().includes(wanted));
  if (accounts.length === 0) return { ok: false, text: '그 계정의 메일이 연결돼 있지 않아요.', say: true };
  // 네이버 편지함은 바꾸지 않는다.
  accounts = accounts.filter((c) => c.provider !== 'naver');
  if (accounts.length === 0) return { ok: false, text: NAVER_ONLY_TEXT, say: true };
  if (action === 'label_create') accounts = accounts.slice(0, 1);

  const timeZone = await timeZoneOf(deps, o.userId);
  let found: Found[];
  let more = false;
  try {
    if (action === 'label_create') found = [{ connection: accounts[0]!, items: [], walls: [] }];
    else ({ found, more } = await search(deps, o.userId, accounts, action, terms, timeZone));
  } catch (e) {
    console.warn('[worker] 바꿀 메일 찾기 실패', { error: (e as Error).name });
    const reason = e instanceof ConnectionClosed ? e.reason : 'error';
    return { ok: false, text: reason === 'locked' ? LOCKED_TEXT : reason === 'reconnect' ? RECONNECT_TEXT : FAILED_TEXT, say: true };
  }
  if (found.length === 0) return { ok: false, text: NOT_FOUND_TEXT, say: true };

  // 읽기만 허락한 연결에는 다시 동의 카드를 올리고, 바꿀 수 있는 연결의 것은 이어서 한다.
  const denied = found.filter((f) => !f.connection.canWrite);
  // 권한이 없는 계정에서 맞은 것도 대상 수에 든다: 한 통만 맞았을 때만 카드 없이 한다.
  const count = found.reduce((n, f) => n + f.items.length, 0);
  found = found.filter((f) => f.connection.canWrite);
  if (denied.length > 0) {
    if (o.messageId) for (const d of denied) await offerConnectCard(deps, { userId: o.userId, messageId: o.messageId, provider: d.connection.provider, connectionId: d.connection.id, card: NO_PERMISSION_CARD });
    if (found.length === 0) {
      return o.messageId
        ? { ok: true, done: false, why: '권한이 더 필요하다. 다시 동의한 뒤에 다시 부탁해야 한다' }
        : { ok: false, text: NO_PERMISSION_CARD.title, say: true };
    }
  }

  const quote = saidNow(o.latest, o.input);
  // 말에 없는 계정으로 좁혀 한 통이 된 것은 바로 하지 않는다.
  const narrowed = !!wanted && linked > 1 && !quote?.toLowerCase().includes(wanted);
  const setting = actionModes(found[0]!.connection.actions)[action === 'trash' ? 'mailTrash' : 'mailOrganize'];
  const block =
    setting === 'ask' || found.some((f) => actionModes(f.connection.actions)[action === 'trash' ? 'mailTrash' : 'mailOrganize'] === 'ask')
      ? '먼저 묻는 설정'
      : action !== 'label_create' && (count !== 1 || more)
        ? more ? `${ITEMS_MAX}통이 넘는다. 새것 ${ITEMS_MAX}통만 올렸다` : `${count}통`
        : !quote || narrowed || !backed(deps, quote, o.latest!.text, terms, label, found[0]!.walls[0] ?? null, timeZone)
          ? '단추로 확인'
          : null;
  const account = (c: Connection) => (accounts.length > 1 ? c.accountEmail : null);
  if (block === null) {
    const f = found[0]!;
    return direct(deps, o.userId, { connectionId: f.connection.id, action, label, items: f.items }, account(f.connection));
  }
  for (const f of found) {
    await insertMailCard(deps, {
      userId: o.userId,
      taskId: o.taskId,
      payload: { connectionId: f.connection.id, action, label, items: f.items },
      title: WORDS[action].ask(f.items.length),
      approveLabel: WORDS[action].approve,
      account: account(f.connection),
    });
  }
  return { ok: true, done: false, why: denied.length > 0 ? `${block}. 권한이 없는 계정의 메일은 다시 동의해야 바꾼다` : block };
}

/** [from] 상태인 카드를 [outcome] 으로 옮긴다. 하지 못한 것은 그 사이에 연결을 끊었으면 값을 지우고 닫는다. */
async function close(deps: FeatureDeps, userId: string, actionId: string, from: PendingActionState[], outcome: Outcome): Promise<void> {
  const envs = await deps.db.transaction(async (tx) => {
    const [seen] = await tx.select({ payload: pendingActions.payload }).from(pendingActions).where(and(eq(pendingActions.id, actionId), eq(pendingActions.userId, userId))).limit(1);
    const connectionId = (seen?.payload as Partial<MailChangePayload> | undefined)?.connectionId;
    let final = outcome;
    let wipe = false;
    if (outcome.state !== 'done' && connectionId) {
      const [conn] = await tx.select({ status: connections.status }).from(connections).where(eq(connections.id, connectionId)).for('share');
      if (!conn || conn.status === 'disconnecting') {
        final = { state: 'expired', text: DISCONNECTED_TEXT };
        wipe = true;
      }
    }
    const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, actionId), eq(pendingActions.userId, userId))).for('update');
    if (!a || !from.includes(a.state)) return [] as Envelope[];
    const version = a.version + 1;
    await tx.update(pendingActions).set({ state: final.state, version, ...(wipe ? { payload: {} } : {}) }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    if (!card) return [];
    const ops: PatchOp[] = [
      { op: 'replace', path: '/status', value: final.state },
      { op: 'replace', path: '/statusText', value: final.text },
      { op: 'replace', path: '/version', value: version },
      ...(final.state === 'failed' ? ([{ op: 'replace', path: '/approveLabel', value: (a.payload as MailChangePayload).undo ? '다시 되돌리기' : RETRY_LABEL }] as PatchOp[]) : []),
      ...(wipe ? ([{ op: 'replace', path: '/items', value: [] }, { op: 'replace', path: '/label', value: null }, { op: 'replace', path: '/account', value: null }] as PatchOp[]) : []),
    ];
    return [(await patchCardTx(tx, { userId, cardId: card.id, ops })).env];
  });
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
}

/** 원래와 다른 곳으로 가거나 일부만 돌아간 것은 그대로 말한다. 폴더를 남기지 않은 Outlook 의 것은 받은 편지함으로 간다. */
function undoneText(provider: string, payload: MailChangePayload, changed: string[], wanted: number): string {
  let moved = '';
  if (provider === 'microsoft' && payload.action === 'untrash' && changed.some((id) => !payload.inbox?.includes(id) && !payload.from?.[id])) moved = '받은 편지함으로 옮겨 ';
  if (provider === 'microsoft' && payload.action === 'archive') moved = '보관함으로 옮겨 ';
  return changed.length < wanted ? `${moved}${changed.length}통만 되돌렸어요` : `${moved}${UNDONE_TEXT}`;
}

async function changeApproved(deps: FeatureDeps, job: { userId: string; actionId: string }): Promise<void> {
  const [action] = await deps.db
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.id, job.actionId), eq(pendingActions.userId, job.userId), eq(pendingActions.kind, 'mail_change'), eq(pendingActions.state, 'approved')))
    .limit(1);
  if (!action) return;
  const payload = action.payload as MailChangePayload;
  const finish = (outcome: Outcome) => close(deps, job.userId, action.id, ['approved'], outcome);
  const [conn] = await deps.db.select({ status: connections.status, mailOn: connections.mailOn, provider: connections.provider }).from(connections).where(and(eq(connections.id, payload.connectionId), eq(connections.userId, job.userId))).limit(1);
  if (!conn || conn.status === 'disconnecting') return finish({ state: 'expired', text: DISCONNECTED_TEXT });
  if (!conn.mailOn) return finish({ state: 'failed', text: '메일을 꺼 두어 하지 않았어요' });
  let got: Awaited<ReturnType<typeof apply>>;
  try {
    got = await apply(deps, job.userId, payload, '메일 바꾸기');
  } catch (e) {
    const reason = e instanceof ConnectionClosed ? e.reason : 'error';
    console.warn('[worker] 메일 바꾸기 실패', { reason, error: (e as Error).name });
    return finish({ state: 'failed', text: reason === 'locked' ? LOCKED_TEXT : reason === 'reconnect' ? RECONNECT_TEXT : payload.undo ? UNDO_FAILED_TEXT : FAILED_TEXT });
  }
  if (!payload.undo) {
    // 라벨만 만드는 것은 바뀐 메일이 없어도 한 일이 있다.
    const count = payload.action === 'label_create' ? got.wanted : got.changed.length;
    const nothing = count === 0 && !(payload.action === 'label_create' && got.created);
    return finish({ state: 'done', text: nothing ? ALREADY_TEXT : WORDS[payload.action as MailAction].done(count) });
  }
  // 새로 만든 라벨을 지우는 되돌리기는 바뀐 메일이 없다.
  if (payload.action === 'label_delete') return finish({ state: 'done', text: UNDONE_TEXT });
  if (got.changed.length === 0) return finish({ state: 'expired', text: UNDO_FAILED_TEXT });
  await finish({ state: 'done', text: undoneText(conn.provider, payload, got.changed, got.wanted) });
}

/** 24시간 지난 카드를 닫고, job 을 잃은 승인 카드를 다시 넣고, 오래전에 닫힌 카드의 값을 비운다. */
async function sweep(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const mine = eq(pendingActions.kind, 'mail_change');
  const old = await deps.db
    .select({ id: pendingActions.id, userId: pendingActions.userId })
    .from(pendingActions)
    .where(and(mine, inArray(pendingActions.state, ['open', 'failed']), lt(pendingActions.expiresAt, now)));
  for (const a of old) await close(deps, a.userId, a.id, ['open', 'failed'], { state: 'expired', text: EXPIRED_TEXT });

  await deps.db
    .update(pendingActions)
    .set({ payload: {} })
    .where(and(mine, inArray(pendingActions.state, ['done', 'dismissed', 'expired']), lt(pendingActions.expiresAt, new Date(now.getTime() - PAYLOAD_TTL_MS)), sql`${pendingActions.payload} <> '{}'::jsonb`));

  const stuck = await deps.db.select().from(pendingActions).where(and(mine, eq(pendingActions.state, 'approved')));
  for (const a of stuck) {
    const at = Date.parse((a.payload as MailChangePayload).approvedAt ?? '');
    if (now.getTime() - at < RETRY_APPROVED_MS) continue;
    await deps.queues.connect.add('mail_change', { kind: 'mail_change', userId: a.userId, actionId: a.id }, { jobId: `mail-change-${a.id}-${a.version}` });
  }
}

const replyOf = (made: Extract<Made, { ok: true }>) => (made.done ? '했다. 결과와 「되돌리기」 단추를 띄웠다.' : `카드를 올렸다${made.why ? `(${made.why})` : ''}. 사용자가 단추를 눌러야 된다. 했다고 말하지 않는다.`);

export const changeMailFeature: WorkerFeature = {
  name: 'connect-change-mail',
  connectJobs: { mail_change: changeApproved },
  sweep,

  async chatTools(deps, ctx) {
    // 통화에는 메일 도구를 주지 않는다.
    if (ctx.call || (await mailConnections(deps, ctx.userId)).length === 0) return null;
    return {
      tools: changeMailToolSet(),
      guides: [GUIDE], plain: true,
      connected: { mail: true },
      runsInTask: [CHANGE_MAIL],
      run: async (calls: AgentCall[]) => {
        // 이번 말이 사용자의 말이 아니면(둘러보기 「제안」) 앞의 말을 빌려 하지 않는다.
        const said = ctx.userText ? await saidRecently(deps, ctx.userId, ctx.messageId) : [];
        const out = [];
        for (const [n, call] of calls.entries()) {
          const made: Made = n < CALLS_MAX ? await changeOne(deps, { userId: ctx.userId, said, input: call.input, latest: ctx.latest, messageId: ctx.messageId }) : { ok: false, text: `메일 바꾸기는 한 번에 ${CALLS_MAX}번까지다.` };
          if (made.ok) out.push({ call, ok: true, noticed: true, endsTurn: true, text: replyOf(made) });
          else if (made.say) {
            await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text: made.text }, clientId: `mail-change:${ctx.messageId}:${n}` });
            out.push({ call, ok: true, noticed: true, endsTurn: true, text: `못 했다. 사용자에게 알렸다: ${made.text}` });
          } else out.push({ call, ok: false, text: made.text, fallback: '메일을 바꾸지 못했어요. 어느 메일인지 다시 말해 주세요.' });
        }
        return out;
      },
    };
  },

  async taskTools(deps, ctx) {
    if ((await mailConnections(deps, ctx.userId)).length === 0) return null;
    return {
      tools: changeMailToolSet(),
      guides: [GUIDE], plain: true,
      connected: { mail: true },
      run: async (call: AgentCall) => {
        // 작업·예약은 늘 카드다(`latest` 를 주지 않는다).
        const made = await changeOne(deps, { userId: ctx.userId, taskId: ctx.taskId, said: await saidForTask(deps, ctx.userId, ctx.taskId), input: call.input });
        return { ok: made.ok, label: '메일 확인 카드', text: made.ok ? replyOf(made) : made.text };
      },
    };
  },
};
