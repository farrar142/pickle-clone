// 연결 마무리(connect.complete)·끊기(connect.disconnect)·request_connection 도구·정리(명세 06 §4·§5).
import { SETUP_LEFTOVER_TEXT } from '../connect/setupTask.js';
import { and, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { automations, connectFlows, connections, memories, memorySources, pendingActions, cards, schedules, syncJobs, vaultKeys, heldNotices, phonebookEntries, phonebookSyncs } from '@pickle/db';
import { connectionToolSet, readerProviders, type AgentCall } from '@pickle/agent';
import { hasCalendarDevice, missingConnection, patchCardTx, postMessage, publishEnvelope, publishEvent, triggerOf, type Envelope } from '@pickle/events';
import { itemBindBytes, VaultError, verifyVaultSignature, type VaultRecord } from '@pickle/vault';
import { CARD, PROVIDER_NAMES, RESUME_MS } from '../connect/reconnect.js';
import { NAVER_SITE, GOOGLE_CALENDAR_SCOPE, GOOGLE_DRIVE_SCOPE, GOOGLE_MAIL_SCOPE, GOOGLE_MAIL_WRITE_SCOPE, GOOGLE_SCOPES, hasMicrosoftScope, isOAuthProvider, MICROSOFT_CALENDAR_SCOPE, MICROSOFT_MAIL_SCOPES, NAVER_FLOW, OAUTH_PROVIDERS, readScopes, unreadScopes, type ConnectionFailedReason, type ConnectProvider, type NaverFlowPayload, type OAuthProvider, type PatchOp } from '@pickle/protocol';
import type { ConnectJob } from '@pickle/queues';
import { pauseAutomation } from './engine.js';
import { isKorean } from '../base/phonebook.js';
import { dropStalePending, makePending, takePending } from './made.js';
import type { FeatureDeps, WorkerFeature } from '../base/feature.js';
import { emit } from '../connect/events.js';
import { accountFrom, accountOf, ConnectionClosed, exchangeCode, oauthApp, OAUTH_SITES, revokeGoogle, revokeToken, type TokenAnswer } from '../connect/google.js';
import { NODE_FLOW, nodeOAuth } from '../connect/node.js';
import { dropSealedSetup } from '../connect/setupSealed.js';
import { ImapError, imapLogin, nodeNaver, openAppPassword } from '../connect/imap.js';
import { markReconnect, offerConnectCard } from '../connect/reconnect.js';
import { connectedServices } from '../connect/state.js';
import { recordName } from '../base/recordName.js';

type Job<K extends ConnectJob['kind']> = Extract<ConnectJob, { kind: K }>;
type Connection = typeof connections.$inferSelect;

/** 「끊는중」이 이보다 오래 남으면 다시 넣는다. */
export const DISCONNECT_RETRY_MS = 60_000;
/** 제공자의 연결이 만드는 기억의 출처. */
const MEMORY_SOURCES: Record<ConnectProvider, string[]> = { google: ['gmail', 'calendar'], microsoft: ['outlook', 'calendar'], naver: ['naver'] };
const ACCESS_OFF_TEXT = '접근이 꺼져 있어 연결하지 못했어요. 앱을 연 뒤 다시 연결해 주세요.';
const FAILED_TEXT: Record<ConnectProvider, Partial<Record<ConnectionFailedReason, string>> & { failed: string }> = {
  google: {
    no_scope: '요청한 권한을 모두 허용하지 않아 연결하지 않았어요.',
    in_use: '이 구글 계정은 다른 사용자에게 연결돼 있어요.',
    wrong_account: '처음 연결한 계정으로만 다시 연결할 수 있어요. 원래 계정을 골라 주세요.',
    access_off: ACCESS_OFF_TEXT,
    failed: '구글 연결을 마치지 못했어요. 처음부터 다시 해 주세요.',
  },
  microsoft: {
    no_scope: '요청한 권한을 모두 허용하지 않아 연결하지 않았어요.',
    in_use: '이 Microsoft 계정은 다른 사용자에게 연결돼 있어요.',
    wrong_account: '처음 연결한 계정으로만 다시 연결할 수 있어요. 원래 계정을 골라 주세요.',
    access_off: ACCESS_OFF_TEXT,
    failed: 'Microsoft 연결을 마치지 못했어요. 처음부터 다시 해 주세요.',
  },
  naver: {
    in_use: '이 네이버 메일은 다른 사용자에게 연결돼 있어요.',
    wrong_account: '처음 연결한 메일 주소로만 다시 연결할 수 있어요.',
    access_off: ACCESS_OFF_TEXT,
    auth: '네이버 메일에 로그인하지 못했어요. 네이버에서 2단계 인증과 IMAP 사용을 켰는지, 애플리케이션 비밀번호가 맞는지 확인해 주세요.',
    failed: '네이버 메일에 연결하지 못했어요. 잠시 뒤에 다시 해 주세요.',
  },
};
const NAVER_GUIDE_TEXT = '연결은 끊었어요. 네이버에서 만든 애플리케이션 비밀번호도 지워 주세요.';
const SETUP_EXPIRED_TEXT = '시간이 지나 네이버 메일 설정을 마치지 못했어요. 「피클에게 설정 맡기기」로 다시 시작해 주세요. 네이버에 남은 「Pickle」 애플리케이션 비밀번호는 지워 주세요.';
const SETUP_GUIDE = '네이버 애플리케이션 비밀번호 화면은 브라우저·PC 도구로 열지 않는다. 설정은 연결 화면이나 네이버 메일 연결 카드의 「피클에게 설정 맡기기」로 안내한다.';
/** 비밀번호는 카드와 화면으로만 받는다(명세 06 §4). */
const PASSWORD_GUIDE =
  '사용자가 채팅에 네이버 애플리케이션 비밀번호를 적으면 그 값을 쓰거나 옮겨 적지 않는다. 네이버에서 그 비밀번호를 지우고 새로 만들어, 채팅이 아니라 네이버 메일 연결 칸에 넣으라고 안내한다.';
/** 저장된 사람이 있을 때 연결 카드를 띄워 주는 말. 「전화 연결해 줘」는 아니다. 한국어가 아닌 말은 모델의 판단에 맡긴다. */
const ASKS_PHONEBOOK = /(?:연락처|주소록|전화번호부)[^.!?\n]{0,12}?(?:연결|연동|동기화)|(?:연결|연동|동기화)[^.!?\n]{0,8}(?:연락처|주소록)|(?:연락처|주소록|전화번호부)\s*(?:를|을|도)?\s*(?:좀\s*)?(?:가져[오와]|불러\s*[오와])/;
const asksPhonebook = (said: string): boolean => !isKorean(said) || ASKS_PHONEBOOK.test(said.replace(/전화\s*(?:로\s*)?연결/g, ''));
const MICROSOFT_REVOKE_TEXT = '연결은 끊었어요. Microsoft 에 남은 권한은 Microsoft 계정의 앱 권한에서 직접 지워 주세요.';
const REVOKE_GUIDE_TEXT = '연결은 끊었어요. 구글에 남은 권한은 구글 계정의 「타사 앱 및 서비스」에서 직접 지워 주세요.';

class Rejected extends Error {
  constructor(readonly reason: ConnectionFailedReason) {
    super(reason);
  }
}

async function say(deps: FeatureDeps, userId: string, text: string, clientId: string): Promise<void> {
  await postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text }, clientId });
}

async function fail(deps: FeatureDeps, userId: string, provider: ConnectProvider, reason: ConnectionFailedReason, flowState: string): Promise<void> {
  await emit(deps, userId, 'connection.failed', { provider, reason });
  await say(deps, userId, FAILED_TEXT[provider][reason] ?? FAILED_TEXT[provider].failed, `connect:${flowState}`);
}

/** 열린 연결·일정 카드를 닫는다. `payload` 를 비우면 카드에 옮긴 값도 지운다. */
async function closeActions(
  deps: FeatureDeps,
  userId: string,
  where: ReturnType<typeof and>,
  o: { state: 'done' | 'expired'; statusText: string; wipe?: boolean },
): Promise<void> {
  const envs = await deps.db.transaction(async (tx) => {
    const rows = await tx.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), where)).for('update');
    const out: Envelope[] = [];
    for (const a of rows) {
      const version = a.version + 1;
      await tx.update(pendingActions).set({ state: o.state, version, ...(o.wipe ? { payload: {} } : {}) }).where(eq(pendingActions.id, a.id));
      const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
      if (!card) continue;
      const ops: PatchOp[] = [
        { op: 'replace', path: '/status', value: o.state },
        { op: 'replace', path: '/statusText', value: o.statusText },
        { op: 'replace', path: '/version', value: version },
        ...(o.wipe && a.kind === 'mail_change' ? ([{ op: 'replace', path: '/items', value: [] }, { op: 'replace', path: '/label', value: null }, { op: 'replace', path: '/account', value: null }] as PatchOp[]) : []),
        ...(o.wipe && a.kind === 'mail_send'
          ? ([...['to', 'cc', 'bcc', 'attachments'].map((k) => ({ op: 'replace', path: `/${k}`, value: [] })), ...['account', 'subject', 'content'].map((k) => ({ op: 'replace', path: `/${k}`, value: '' })), { op: 'replace', path: '/notice', value: null }, { op: 'replace', path: '/choice', value: null }] as PatchOp[])
          : []),
        ...(o.wipe && a.kind.startsWith('calendar_') ? ([{ op: 'replace', path: '/rows', value: [] }, { op: 'replace', path: '/source', value: null }, { op: 'add', path: '/quote', value: null }] as PatchOp[]) : []),
      ];
      out.push((await patchCardTx(tx, { userId, cardId: card.id, ops })).env);
    }
    return out;
  });
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
}

/**
 * 멈춘 읽기는 끊긴 자리에서 잇고, 아직 첫 읽기를 안 한 몫이 있는데 도는 첫 읽기가 없으면 새로 줄 세운다.
 * 도는 첫 읽기가 있으면 그것이 끝날 때 남은 몫을 잇는다(`sync.ts`).
 */
async function queueRead(deps: FeatureDeps, userId: string, row: Connection): Promise<void> {
  const active = await deps.db.select().from(syncJobs).where(and(eq(syncJobs.connectionId, row.id), inArray(syncJobs.status, ['queued', 'reading', 'stopped'])));
  const ids = active.filter((j) => j.status !== 'reading').map((j) => j.id);
  if (ids.length > 0) await deps.db.update(syncJobs).set({ status: 'queued' }).where(inArray(syncJobs.id, ids));
  const unread = unreadScopes(row);
  if ((unread.mail || unread.calendar) && !active.some((j) => j.kind === 'first')) {
    ids.push((await deps.db.insert(syncJobs).values({ connectionId: row.id, kind: 'first' }).returning({ id: syncJobs.id }))[0]!.id);
  }
  for (const id of ids) await deps.queues.sync.add('sync', { userId, syncJobId: id }, { jobId: `sync-${id}` });
  if (ids.length > 0) await emit(deps, userId, 'connection.updated', { connectionId: row.id });
}

/** 동의를 마친 계정. 토큰을 어디에 어떻게 두는지는 `keep`·`discard` 가 안다. */
interface Grant {
  account: { sub: string; email: string } | null;
  scopes: string[];
  /** refresh token 을 받았는가. */
  lasting: boolean;
  keep: () => Promise<VaultRecord>;
  discard: () => Promise<unknown>;
}

/** 버리는 토큰은 그 계정을 쓰는 연결이 어디에도 없을 때만 회수한다(회수는 같은 계정의 다른 연결까지 끊는다). */
async function discardUnused(deps: FeatureDeps, accountKey: string, grant: Grant): Promise<void> {
  const [used] = await deps.db.select({ id: connections.id }).from(connections).where(eq(connections.accountKey, accountKey)).limit(1);
  if (!used) await grant.discard();
}

/** 허락받은 것과, 연결이 끝나려면 받아야 하는 것을 다 받았는가. */
function grantedOf(provider: OAuthProvider, scopes: string[]) {
  if (provider === 'microsoft') {
    const mail = MICROSOFT_MAIL_SCOPES.every((s) => hasMicrosoftScope(scopes, s));
    const calendar = hasMicrosoftScope(scopes, MICROSOFT_CALENDAR_SCOPE);
    return { complete: mail && calendar, granted: { mail, mailWrite: mail, calendar, drive: undefined as boolean | undefined } };
  }
  const mailWrite = scopes.includes(GOOGLE_MAIL_WRITE_SCOPE);
  return {
    // `openid`·`email` 은 계정을 읽은 것으로 안다.
    complete: GOOGLE_SCOPES.every((s) => !s.startsWith('https://') || scopes.includes(s)),
    granted: { mail: mailWrite || scopes.includes(GOOGLE_MAIL_SCOPE), mailWrite, calendar: scopes.includes(GOOGLE_CALENDAR_SCOPE), drive: scopes.includes(GOOGLE_DRIVE_SCOPE) || undefined },
  };
}

async function save(deps: FeatureDeps, flow: { userId: string; connectionId: string | null }, provider: OAuthProvider, grant: Grant): Promise<Connection> {
  const { userId } = flow;
  const { account, scopes } = grant;
  if (!account) throw new Rejected('failed');
  const accountKey = `${provider}:${account.sub}`;
  const { complete, granted } = grantedOf(provider, scopes);
  try {
    const [existing] = await deps.db.select().from(connections).where(eq(connections.accountKey, accountKey)).limit(1);
    if (existing && existing.userId !== userId) throw new Rejected('in_use');
    if (flow.connectionId && existing?.id !== flow.connectionId) throw new Rejected('wrong_account');
    if (existing?.status === 'disconnecting') throw new Rejected('failed');
    // 요청한 것을 다 받아야 연결이 끝난다.
    if (!complete) throw new Rejected('no_scope');
    if (!grant.lasting) throw new Rejected('failed');
    const record = await grant.keep();
    // 전에 받지 못한 쪽을 이번에 받았으면 켜고, 사용자가 끈 쪽은 끈 채로 둔다.
    const before = existing?.granted as { mail: boolean; calendar: boolean; drive?: boolean } | null | undefined;
    const values = {
      accountEmail: account.email,
      granted,
      keyRecord: record,
      status: 'connected' as const,
      mailOn: granted.mail && (before?.mail ? existing!.mailOn : true),
      calendarOn: granted.calendar && (before?.calendar ? existing!.calendarOn : true),
      driveOn: !!granted.drive && (before?.drive ? existing!.driveOn : true),
      // 옛 허락으로 읽은 몫을 적어 둔다. 새로 허락한 쪽은 안 읽은 것으로 남는다.
      ...(existing ? { cursors: { ...(existing.cursors as object | null), read: readScopes(existing.cursors, before) } } : {}),
    };
    const [row] = existing
      ? await deps.db.update(connections).set(values).where(and(eq(connections.id, existing.id), ne(connections.status, 'disconnecting'))).returning()
      // 새 연결은 첫 확인에서 먼저 짚는다(명세 22 §4).
      : await deps.db.insert(connections).values({ ...values, cursors: { greet: { mail: granted.mail, calendar: granted.calendar } }, userId, provider, accountKey }).onConflictDoNothing({ target: connections.accountKey }).returning();
    if (!row) throw new Rejected('failed');
    return row;
  } catch (e) {
    await discardUnused(deps, accountKey, grant);
    throw e;
  }
}

/** 토큰을 직접 받아 refresh token 을 금고에 봉한다. */
async function exchangedGrant(deps: FeatureDeps, userId: string, provider: OAuthProvider, answer: TokenAnswer): Promise<Grant> {
  return {
    account: accountOf(answer.idToken),
    scopes: answer.scopes,
    lasting: !!answer.refreshToken,
    keep: async () => {
      const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
      if (!key || !deps.vault) throw new Rejected('failed');
      try {
        return (await deps.vault.store({ userId, keyId: key.keyId, name: recordName(), sites: [OAUTH_SITES[provider]], value: answer.refreshToken!, context: `${PROVIDER_LABEL[provider]} 연결` })).record;
      } catch (e) {
        throw new Rejected(e instanceof VaultError && e.code === 'delegation_absent' ? 'access_off' : 'failed');
      }
    },
    discard: () => revokeToken(oauthApp(deps.connect, provider)!, answer.refreshToken ?? answer.accessToken),
  };
}

/** 노드가 승인 코드를 바꿔 토큰을 든다. 여기에는 공개하기로 한 값만 온다. */
const PROVIDER_LABEL: Record<OAuthProvider, string> = { google: '구글', microsoft: 'Microsoft' };

async function nodeGrant(deps: FeatureDeps, flow: { userId: string; state: string }, provider: OAuthProvider, code: string): Promise<Grant> {
  const node = nodeOAuth(deps.connect, provider, deps.vault);
  if (!node) throw new Rejected('failed');
  const call = { userId: flow.userId, definitions: node.definitions, context: `${PROVIDER_LABEL[provider]} 연결` };
  const { record, public: open } = await node.connected.oauthComplete({ ...call, state: flow.state, code, client: node.client }).catch((e: unknown) => {
    throw new Rejected(e instanceof VaultError && e.code === 'delegation_absent' ? 'access_off' : 'failed');
  });
  const { token, id_token_claims: claims, has_refresh_token: lasting } = open as { token?: { scope?: unknown }; id_token_claims?: { sub?: unknown; email?: unknown; preferred_username?: unknown }; has_refresh_token?: unknown };
  return {
    account: accountFrom(claims),
    scopes: typeof token?.scope === 'string' ? token.scope.split(' ') : [],
    lasting: lasting === true,
    keep: async () => record,
    discard: () => node.connected.revoke({ ...call, record, client: node.client }).catch(() => console.warn('[worker] 버리는 토큰 회수 실패')),
  };
}

/** 노드가 두 메일 주소에 로그인해 본다. 기록에 든 계정이 말한 주소와 같아야 한다. */
async function verifyNaver(deps: FeatureDeps, o: { userId: string; record: VaultRecord; bind: string; signPk: string; keyId: string; email: string }): Promise<void> {
  const bytes = itemBindBytes({ userId: o.userId, recordIds: [o.record.id], sites: [NAVER_SITE], allowPlain: false });
  const node = deps.vault?.connected;
  if (!node || o.record.key_id !== o.keyId || !verifyVaultSignature(o.signPk, bytes, o.bind)) throw new Rejected('failed');
  let answer;
  try {
    answer = await node.mailVerify({ userId: o.userId, record: o.record, context: '네이버 메일 연결' });
  } catch (e) {
    throw new Rejected(e instanceof VaultError && e.code === 'delegation_absent' ? 'access_off' : 'failed');
  }
  if (answer.result === 'login_refused') throw new Rejected('auth');
  if (answer.result !== 'ok' || (JSON.parse(answer.data.toString()) as { identity?: string }).identity?.toLowerCase() !== o.email.toLowerCase()) throw new Rejected('failed');
}

/** 비밀번호로 IMAP 에 로그인해 본 뒤에만 연결을 만든다. */
async function saveNaver(deps: FeatureDeps, flow: { userId: string; connectionId: string | null }, payload: NaverFlowPayload): Promise<Connection> {
  const { userId } = flow;
  const record = payload.record as VaultRecord;
  const accountKey = `naver:${payload.email}`;
  const [key] = await deps.db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
  if (!key) throw new Rejected('failed');
  try {
    if (record.kind === 'app_password') await verifyNaver(deps, { userId, record, bind: payload.bind, signPk: key.signPk, keyId: key.keyId, email: payload.email });
    else {
      const password = await openAppPassword(deps, { userId, record, bind: payload.bind, signPk: key.signPk, keyId: key.keyId, context: '네이버 메일 연결' });
      await (await imapLogin(deps.connect.naverImap, payload.email, password)).close();
    }
  } catch (e) {
    if (e instanceof Rejected) throw e;
    if (e instanceof ImapError && e.code === 'auth') throw new Rejected('auth');
    throw new Rejected(e instanceof ConnectionClosed && e.reason === 'locked' ? 'access_off' : 'failed');
  }
  // 로그인해 본 뒤에 본다: 남의 주소가 연결돼 있는지는 그 메일의 주인만 안다.
  const [existing] = await deps.db.select().from(connections).where(eq(connections.accountKey, accountKey)).limit(1);
  if (existing && existing.userId !== userId) throw new Rejected('in_use');
  if (flow.connectionId && existing?.id !== flow.connectionId) throw new Rejected('wrong_account');
  if (existing?.status === 'disconnecting') throw new Rejected('failed');
  const values = {
    accountEmail: payload.email,
    granted: { mail: true, calendar: false },
    keyRecord: record.kind === 'vault_secret' && nodeNaver(deps) ? { ...record, release: true } : record,
    bind: payload.bind,
    status: 'connected' as const,
    mailOn: existing ? existing.mailOn : true,
    calendarOn: false,
  };
  const [row] = existing
    ? await deps.db.update(connections).set(values).where(and(eq(connections.id, existing.id), ne(connections.status, 'disconnecting'))).returning()
    : await deps.db.insert(connections).values({ ...values, cursors: { greet: { mail: true } }, userId, provider: 'naver', accountKey }).onConflictDoNothing({ target: connections.accountKey }).returning();
  if (!row) throw new Rejected('failed');
  return row;
}

async function saveOAuth(deps: FeatureDeps, flow: { userId: string; state: string; connectionId: string | null; codeVerifier: string }, provider: OAuthProvider, code: string): Promise<Connection> {
  const app = oauthApp(deps.connect, provider);
  if (!app) throw new Rejected('failed');
  const grant = flow.codeVerifier === NODE_FLOW ? await nodeGrant(deps, flow, provider, code) : await exchangedGrant(deps, flow.userId, provider, await exchangeCode(app, code, flow.codeVerifier));
  return save(deps, flow, provider, grant);
}

function connectedText(row: Connection): string {
  const unread = unreadScopes(row);
  const reading = unread.mail ? (unread.calendar ? ' 메일과 일정을 읽고 있어요.' : ' 메일을 읽고 있어요.') : unread.calendar ? ' 일정을 읽고 있어요.' : '';
  if (row.provider === 'naver') return `${row.accountEmail} 네이버 메일을 연결했어요.${reading}`;
  return `${row.accountEmail} ${row.provider === 'microsoft' ? 'Microsoft' : '구글'} 계정을 연결했어요.${reading}`;
}

/** 연결을 만든 뒤: 알리고, 연결 카드를 닫고, 밀린 일을 잇고, 첫 읽기를 줄 세운다. */
async function linked(deps: FeatureDeps, userId: string, provider: ConnectProvider, row: Connection, key: string): Promise<void> {
  // `linked` 는 연결 흐름이 끝났다는 뜻이다. 앱은 이것으로 다른 `connection.updated` 와 가른다.
  await emit(deps, userId, 'connection.updated', { connectionId: row.id, linked: provider });
  await say(deps, userId, connectedText(row), `connect:${key}`);
  const pending = await takePending(deps, userId, provider);
  await closeActions(deps, userId, and(eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'provider' = ${provider}`), { state: 'done', statusText: '연결했어요' });
  // 첫 읽기 앞에서 만든다: 읽기를 마치고 나오는 브리핑 제안이 그 뒤에 온다.
  await makePending(deps, userId, pending);
  await queueRead(deps, userId, row);
}

async function complete(deps: FeatureDeps, job: Job<'complete'>): Promise<void> {
  // api 가 표를 쓴 흐름만 한 번 잡는다. 코드와 verifier 는 잡는 즉시 행에서 지우고, 행은 끝날 때 지운다(죽으면 정리가 알린다).
  const flow = await deps.db.transaction(async (tx) => {
    const [row] = await tx.select().from(connectFlows).where(and(eq(connectFlows.state, job.flowState), eq(connectFlows.userId, job.userId))).for('update').limit(1);
    if (!row?.code || row.ticket !== null) return null;
    await tx.update(connectFlows).set({ code: null, codeVerifier: '' }).where(eq(connectFlows.state, row.state));
    return row;
  });
  if (!flow) return;
  // 네이버 흐름은 동의 화면이 없어 `code` 에 주소와 봉한 기록이 있다(api 의 `/v1/connections/naver`).
  const provider: ConnectProvider = flow.appChallenge === NAVER_FLOW ? 'naver' : flow.provider;
  try {
    const row = provider === 'naver' ? await saveNaver(deps, flow, JSON.parse(flow.code!) as NaverFlowPayload) : await saveOAuth(deps, flow, provider, flow.code!);
    // 연결은 이미 저장됐다. 뒤따르는 일이 실패해도 연결하지 못했다고 하지 않고, 첫 읽기는 한 번 더 세워 본다.
    await linked(deps, job.userId, provider, row, flow.state).catch(async (e: Error) => {
      console.warn('[worker] 연결 뒤처리 실패', { provider, error: e.name });
      await queueRead(deps, job.userId, row).catch(() => {});
    });
  } catch (e) {
    const reason = e instanceof Rejected ? e.reason : 'failed';
    console.warn('[worker] 연결 실패', { provider, reason, error: (e as Error).name });
    await fail(deps, job.userId, provider, reason, flow.state);
    if (provider === 'naver' && (JSON.parse(flow.code!) as NaverFlowPayload).setup) await say(deps, job.userId, SETUP_LEFTOVER_TEXT, `setup-leftover:${flow.state}`);
  } finally {
    await deps.db.delete(connectFlows).where(eq(connectFlows.state, flow.state));
  }
}


/** 휴대폰이 잠긴 비밀번호를 받지 않은 채 시간이 지났으면 지우고 알린다. */
async function naverSetupExpired(deps: FeatureDeps, job: Job<'naver_setup_expire'>): Promise<void> {
  const cardId = await dropSealedSetup(deps.redis, job.userId, job.taskId);
  if (!cardId) return;
  await say(deps, job.userId, SETUP_EXPIRED_TEXT, `setup-expired:${job.taskId}`);
  await deps.push.sendTaskDone({ userId: job.userId, taskId: job.taskId, cardId, title: '네이버 메일 설정', ok: false, summary: SETUP_EXPIRED_TEXT }).catch(() => {});
}

/** api 가 만든 설정 작업을 컴퓨터 줄에 세운다. 그사이 취소한 작업은 실행이 집지 않는다. */
async function naverSetupTask(deps: FeatureDeps, job: Job<'naver_setup'>): Promise<void> {
  await deps.queues.computerQueue.enqueue(job.taskId, job.userId);
}

/** 그 연결에서 나온 먼저 말하기의 제안과 그것의 일정 카드를 닫고, 모아 둔 알림에서 뺀다(명세 22 §4). */
async function closeSuggestions(deps: FeatureDeps, userId: string, connectionId: string): Promise<void> {
  const mine = await deps.db
    .select({ id: pendingActions.id })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'), sql`${pendingActions.payload}->>'connectionId' = ${connectionId}`));
  if (mine.length === 0) return;
  const ids = mine.map((a) => a.id);
  const o = { state: 'expired', statusText: '연결을 끊어 닫았어요', wipe: true } as const;
  await closeActions(deps, userId, and(eq(pendingActions.kind, 'calendar_add'), inArray(pendingActions.state, ['open', 'failed']), sql`${pendingActions.payload}->>'suggestionId' IN ${ids}`), o);
  await deps.db.delete(heldNotices).where(and(eq(heldNotices.userId, userId), eq(heldNotices.kind, 'suggestion'), inArray(heldNotices.refId, ids)));
  await closeActions(deps, userId, and(inArray(pendingActions.id, ids), inArray(pendingActions.state, ['open', 'approved'])), o);
}

async function disconnect(deps: FeatureDeps, job: Job<'disconnect'>): Promise<void> {
  const where = and(eq(connections.id, job.connectionId), eq(connections.userId, job.userId), eq(connections.status, 'disconnecting'));
  const [row] = await deps.db.select().from(connections).where(where).limit(1);
  if (!row) return;
  // 이 연결이 필요했던 자동화는 다음 확인을 기다리지 않고 멈춘다.
  const on = await deps.db.select().from(automations).where(and(eq(automations.userId, job.userId), eq(automations.state, 'on'), isNull(automations.deletedAt)));
  for (const a of on) if (await missingConnection(deps.db, job.userId, triggerOf(a), a.action)) await pauseAutomation(deps, a, 'disconnected');
  let revoked = false;
  if (row.provider === 'google' && deps.connect.google && row.keyRecord) {
    revoked = await revokeGoogle(deps, row, '구글 연결 끊기').catch(() => false);
  }
  const [other] = await deps.db.select({ id: connections.id }).from(connections).where(and(eq(connections.userId, job.userId), inArray(connections.provider, [...OAUTH_PROVIDERS]), ne(connections.id, row.id))).limit(1);
  // 일정 카드는 그 연결의 것. 남은 메일·일정 계정이 없으면 모두.
  // 마지막 계정이면 연결이 적히지 않은 넣기 카드도 닫는다. 휴대폰에 쓰는 고치기·지우기 카드는 둔다.
  const cardsOfThis = other
    ? sql`${pendingActions.payload}->>'connectionId' = ${row.id}`
    : isOAuthProvider(row.provider)
      ? sql`(${pendingActions.kind} = 'calendar_add' OR ${pendingActions.payload} ? 'connectionId')`
      : sql`false`;
  await closeActions(deps, job.userId, and(inArray(pendingActions.kind, ['calendar_add', 'calendar_change', 'calendar_delete', 'mail_change', 'mail_send']), inArray(pendingActions.state, ['open', 'failed']), cardsOfThis), { state: 'expired', statusText: '연결을 끊어 닫았어요', wipe: true });
  await closeActions(deps, job.userId, and(eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'connectionId' = ${row.id}`), { state: 'expired', statusText: '연결을 끊었어요' });
  await closeSuggestions(deps, job.userId, row.id);
  const dropped = await deps.db.transaction(async (tx) => {
    // 끊는 중 묶음 저장과 겹치지 않게 연결 행을 먼저 잠근다. 같은 제공자의 것을 모두 잠가, 둘을 한꺼번에 끊어도 뒤의 것이 마지막임을 안다.
    const same = await tx
      .select({ id: connections.id })
      .from(connections)
      .where(and(eq(connections.userId, job.userId), eq(connections.provider, row.provider)))
      .orderBy(connections.id)
      .for('update');
    await tx
      .update(schedules)
      .set({ deletedAt: deps.now(), state: 'ended', nextAt: null, instruction: '' })
      .where(and(eq(schedules.userId, job.userId), eq(schedules.kind, 'check_reply'), sql`${schedules.target}->>'connectionId' = ${row.id}`));
    if (job.deleteMemories) {
      // 앞서 끊은 연결의 기억은 `connection_id` 가 비어 있다. 다른 연결이 남으면 어느 계정 것인지 몰라 둔다.
      const last = same.every((c) => c.id === row.id);
      const orphaned = last ? and(isNull(memories.connectionId), inArray(memories.source, MEMORY_SOURCES[row.provider as ConnectProvider])) : undefined;
      await tx.delete(memories).where(and(eq(memories.userId, job.userId), or(eq(memories.connectionId, row.id), orphaned)));
    }
    // 「말하지 않음」 연결에서도 본 기억은, 그 연결이 사라져도 말할 수 있게 되지 않는다(명세 18 §8).
    if (row.peerShare === 'never') {
      const seen = tx.select({ id: memorySources.memoryId }).from(memorySources).where(eq(memorySources.connectionId, row.id));
      await tx.update(memories).set({ category: null }).where(and(eq(memories.userId, job.userId), inArray(memories.id, seen)));
    }
    // 마감 알림은 행까지 지운다. 남기면 같은 키가 막혀 다시 연결해도 생기지 않는다. 사용자가 멈추거나 지운 것은 둔다.
    const ringing = await tx
      .delete(schedules)
      .where(
        and(
          eq(schedules.userId, job.userId),
          isNull(schedules.deletedAt),
          sql`${schedules.target}->>'origin' = 'deadline' AND ${schedules.target}->>'connectionId' = ${row.id}`,
          or(eq(schedules.state, 'on'), eq(schedules.pausedReason, 'proactive')),
        ),
      )
      .returning({ id: schedules.id });
    const ids = ringing.map((s) => s.id);
    if (ids.length > 0) await tx.delete(heldNotices).where(and(eq(heldNotices.userId, job.userId), eq(heldNotices.kind, 'proactive'), inArray(heldNotices.refId, ids)));
    await tx.delete(connections).where(where);
    return ids;
  });
  for (const scheduleId of dropped) await publishEvent(deps.db, deps.redis, job.userId, 'schedule.updated', { scheduleId });
  await emit(deps, job.userId, 'connection.updated', { connectionId: row.id });
  if (job.deleteMemories) await emit(deps, job.userId, 'memory.updated', {});
  const guide = row.provider === 'naver' ? NAVER_GUIDE_TEXT : row.provider === 'microsoft' ? MICROSOFT_REVOKE_TEXT : revoked ? null : REVOKE_GUIDE_TEXT;
  if (guide) await say(deps, job.userId, guide, `disconnect:${row.id}`);
}

async function sweep(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  await dropStalePending(deps);
  const closing = await deps.db.select().from(connections).where(eq(connections.status, 'disconnecting'));
  for (const row of closing) {
    const asked = (row.cursors as { disconnect?: { at: string; deleteMemories: boolean } } | null)?.disconnect;
    if (asked && now.getTime() - Date.parse(asked.at) < DISCONNECT_RETRY_MS) continue;
    await deps.queues.connect.add('disconnect', { kind: 'disconnect', userId: row.userId, connectionId: row.id, deleteMemories: asked?.deleteMemories ?? false }, { jobId: `disconnect-${row.id}` });
  }

  const expired = await deps.db.delete(connectFlows).where(lt(connectFlows.expiresAt, now)).returning();
  for (const flow of expired) {
    // 동의까지 하고 끝나지 않은 것만 말로 알린다. 동의 화면을 닫고 만 것은 이벤트로 끝낸다.
    const provider: ConnectProvider = flow.appChallenge === NAVER_FLOW ? 'naver' : flow.provider;
    if (flow.code !== null || flow.codeVerifier === '') await fail(deps, flow.userId, provider, 'failed', flow.state);
    else await emit(deps, flow.userId, 'connection.failed', { provider, reason: 'failed' });
  }

  // 새 암호화 키를 만들면 옛 연결 정보는 열 수 없다.
  const stale = await deps.db
    .select({ userId: connections.userId, connectionId: connections.id })
    .from(connections)
    .leftJoin(vaultKeys, eq(vaultKeys.userId, connections.userId))
    .where(and(eq(connections.status, 'connected'), isNotNull(connections.keyRecord), sql`${connections.keyRecord}->>'key_id' IS DISTINCT FROM ${vaultKeys.keyId}`));
  for (const row of stale) await markReconnect(deps, row);
}

/** 채팅에서 계정 연결 카드를 띄울 수 있는 공급자. 읽는 모델이 없으면 연결을 열지 않는다. */
async function accountProviders(deps: FeatureDeps, userId: string): Promise<ConnectProvider[]> {
  if (!deps.connect.enabled || readerProviders(deps.router, userId, deps.connect.personalDataProviders).length === 0) return [];
  return [...(deps.connect.google ? ['google' as const] : []), ...(deps.connect.microsoft ? ['microsoft' as const] : []), 'naver'];
}

/** 앱의 기본 연결을 이름으로 부탁했다(명세 23 §3). 계정이 이미 있어도 카드를 띄운다. 띄울 수 없으면 false. */
async function offerAccountCard(deps: FeatureDeps, o: { userId: string; messageId: string; provider: ConnectProvider }): Promise<boolean> {
  if (!(await accountProviders(deps, o.userId)).includes(o.provider)) return false;
  await offerConnectCard(deps, { ...o, card: CARD[o.provider] });
  return true;
}

export const linkFeature: WorkerFeature = {
  name: 'connect-link',
  accountCard: offerAccountCard,
  connectJobs: { complete, disconnect, naver_setup: naverSetupTask, naver_setup_expire: naverSetupExpired },
  sweep,
  async taskTools(deps) {
    if (!deps.connect.enabled || !deps.connect.naverSetup) return null;
    return { tools: {}, guides: [SETUP_GUIDE], run: async () => ({ ok: false, label: '', text: '' }) };
  },
  async chatTools(deps, ctx) {
    if (!deps.connect.enabled) return null;
    const have = await connectedServices(deps.db, ctx.userId);
    const guides = have.mail ? [] : [PASSWORD_GUIDE];
    if (deps.connect.naverSetup) guides.push(SETUP_GUIDE);
    // 읽는 모델이 없으면 연결을 열지 않는다.
    const offered: (keyof typeof CARD)[] = [];
    // 이미 계정이 있는 연결. 계정을 더 연결해 달라는 말에만 카드를 띄운다.
    const held = new Set<keyof typeof CARD>();
    const phone = await hasCalendarDevice(deps.db, ctx.userId);
    const accounts = await accountProviders(deps, ctx.userId);
    if (accounts.length > 0) {
      offered.push(...accounts);
      if (have.mail && have.calendar) for (const p of accounts) if (p !== 'naver') held.add(p);
      const [naver] = await deps.db.select({ id: connections.id }).from(connections).where(and(eq(connections.userId, ctx.userId), eq(connections.provider, 'naver'))).limit(1);
      if (naver) held.add('naver');
      if (!phone) offered.push('device-calendar');
    }
    // 번호 연락처는 읽는 모델을 쓰지 않는다. 한 번이라도 다 불러왔으면 연결된 것이다.
    let havePeople = false;
    if (deps.phonebook) {
      havePeople = (await deps.db.select({ id: phonebookEntries.id }).from(phonebookEntries).where(eq(phonebookEntries.userId, ctx.userId)).limit(1)).length > 0;
      const [synced] = await deps.db.select({ id: phonebookSyncs.id }).from(phonebookSyncs).where(and(eq(phonebookSyncs.userId, ctx.userId), isNotNull(phonebookSyncs.endedAt))).limit(1);
      if (!synced) offered.push('phonebook');
    }
    const wants = (p: keyof typeof CARD) => offered.includes(p) && !held.has(p);
    if (offered.length === 0) return guides.length ? { tools: {}, guides, plain: true, run: async () => [] } : null;
    return {
      tools: connectionToolSet([...new Set(offered.map((p) => (p === 'device-calendar' || p === 'phonebook' ? 'device' : p)))], { phonebook: offered.includes('phonebook') }),
      plain: true,
      guides: [
        ...guides,
        ...(held.size > 0 ? [`${[...held].map((p) => PROVIDER_NAMES[p as ConnectProvider]).join('·')}은 이미 연결돼 있다. 사용자가 그 계정을 (하나 더) 연결해 달라고 말했을 때만 request_connection 을 service=mail 과 그 provider 로 부른다. 메일·일정을 쓰는 부탁에는 부르지 않는다.`] : []),
        ...(wants('google') || wants('microsoft') ? ['메일이나 일정을 지금 봐야 하는 부탁인데 그것이 연결돼 있지 않으면 request_connection 을 부른다. 지켜보거나 되풀이해 달라는 부탁은 create_automation 만 부른다(연결 카드는 서버가 띄운다).'] : []),
        ...(wants('naver') ? ['사용자가 네이버 메일을 말했는데 네이버 메일이 연결돼 있지 않으면 request_connection 을 provider=naver 로 부른다.'] : []),
        ...(offered.includes('phonebook')
          ? [havePeople
              ? '휴대폰 주소록이 연결돼 있지 않다. 「연락처」·「주소록」을 연결해 달라고 할 때만 request_connection 을 service=phonebook 으로 부른다.'
              : '번호 연락처가 연결돼 있지 않다. 사람의 번호가 필요한데 find_phonebook 에 없거나 「연락처」·「주소록」을 연결해 달라고 하면 request_connection 을 service=phonebook 으로 부른다.']
          : []),
        ...(offered.includes('device-calendar')
          ? ['일정이 있어야 하는데 캘린더가 하나도 연결돼 있지 않거나, 「폰 캘린더」를 연결해 달라고 하면 request_connection 을 service=calendar 로 부른다.']
          : phone
            ? ['휴대폰 캘린더가 연결돼 있다. 일정 때문에 request_connection 을 부르지 않는다(구글 캘린더를 연결해 달라는 말만 부른다).']
            : []),
      ],
      run: async (calls: AgentCall[]) => {
        const input = (calls[0]?.input ?? {}) as { service?: unknown; provider?: unknown };
        // 저장된 사람이 있으면 없는 사람 때문에는 띄우지 않는다.
        if (input.service === 'phonebook' && havePeople && !asksPhonebook(ctx.said ?? ctx.userText)) {
          return calls.map((call) => ({ call, ok: false, text: '연락처는 있다. 찾는 사람이 없으면 「연락처에 {이름} 님이 없어요」라고 답한다.' }));
        }
        const calendar = input.service === 'calendar';
        // 어느 캘린더인지 말하지 않았으면 둘 다 띄워 고르게 한다.
        const wanted: (keyof typeof CARD)[] = input.service === 'phonebook'
          ? ['phonebook']
          : calendar
          ? input.provider === 'device'
            ? ['device-calendar']
            : input.provider === 'google' || input.provider === 'microsoft'
              ? [input.provider]
              : have.calendar || phone
                ? []
                : offered.filter((p) => p === 'google' || p === 'microsoft' || p === 'device-calendar')
          : [input.provider === 'naver' || input.provider === 'microsoft' || input.provider === 'google' ? input.provider : (offered.find((p) => (p === 'google' || p === 'microsoft' || p === 'naver') && !held.has(p)) ?? 'google')];
        // provider 를 말하지 않았으면 이미 있는 연결의 카드는 띄우지 않는다.
        if (!calendar && input.service !== 'phonebook' && !input.provider && held.has(wanted[0]!)) wanted.length = 0;
        const cards = wanted.filter((p) => offered.includes(p));
        if (cards.length === 0) return calls.map((call) => ({ call, ok: false, text: '지금 띄울 수 있는 연결 카드가 아니다.' }));
        const resumeUntil = new Date(deps.now().getTime() + RESUME_MS).toISOString();
        for (const provider of cards) await offerConnectCard(deps, { userId: ctx.userId, messageId: ctx.messageId, provider, card: CARD[provider], ...(provider === 'device-calendar' ? { resumeUntil } : {}) });
        return calls.map((call) => ({ call, ok: true, noticed: true, endsTurn: true, text: '연결 카드를 띄웠다.' }));
      },
    };
  },
};
