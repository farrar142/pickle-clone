import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

export const users = pgTable('users', {
  id: id(),
  name: text('name'),
  birthDate: date('birth_date'),
  termsVersion: text('terms_version'),
  termsAgreedAt: ts('terms_agreed_at'),
  onboardingStep: text('onboarding_step').notNull().default('invite'),
  // 사용자별 이벤트 순번. appendEvent 가 한 트랜잭션에서 올린다.
  lastEventSeq: bigint('last_event_seq', { mode: 'number' }).notNull().default(0),
  notifyTaskDone: boolean('notify_task_done').notNull().default(true),
  createdAt: createdAt(),
});

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
  },
  (t) => [unique('auth_identities_provider_subject_key').on(t.provider, t.subject), index('auth_identities_user_idx').on(t.userId)],
);

export const invites = pgTable(
  'invites',
  {
    id: id(),
    codeHash: text('code_hash').notNull().unique(),
    createdBy: text('created_by'),
    usedBy: uuid('used_by').references(() => users.id),
    usedAt: ts('used_at'),
    createdAt: createdAt(),
  },
  (t) => [check('invites_used_pair', sql`(${t.usedBy} IS NULL) = (${t.usedAt} IS NULL)`)],
);

export const authFlows = pgTable('auth_flows', {
  state: text('state').primaryKey(),
  nonce: text('nonce').notNull(),
  codeVerifier: text('code_verifier').notNull(),
  appChallenge: text('app_challenge').notNull(),
  inviteId: uuid('invite_id').references(() => invites.id),
  expiresAt: ts('expires_at').notNull(),
});

export const authTickets = pgTable('auth_tickets', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  appChallenge: text('app_challenge').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
});

export const devices = pgTable(
  'devices',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    model: text('model'),
    appVersion: text('app_version'),
    fcmToken: text('fcm_token'),
    lastSeenAt: ts('last_seen_at'),
  },
  (t) => [index('devices_user_idx').on(t.userId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
    refreshHash: text('refresh_hash').notNull().unique(),
    prevRefreshHash: text('prev_refresh_hash'),
    // 갱신 토큰 세대. 토큰은 (세션, 세대)에서 결정적으로 만들어져 유예 안 재사용에도 같은 새 토큰을 돌려줄 수 있다.
    refreshGen: integer('refresh_gen').notNull().default(0),
    rotatedAt: ts('rotated_at'),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const pickles = pgTable('pickles', {
  id: id(),
  userId: uuid('user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name'),
  autonomy: text('autonomy'),
  readyAt: ts('ready_at'),
}, (t) => [check('pickles_autonomy_check', sql`${t.autonomy} IN ('ask_always', 'ask_irreversible', 'ask_when_needed')`)]);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id'),
    // 이 메시지를 알린 message.created 이벤트의 번호. 쪽 넘김 기준.
    seq: bigint('seq', { mode: 'number' }),
    role: text('role').notNull(),
    kind: text('kind').notNull(),
    body: jsonb('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('messages_user_client_key').on(t.userId, t.clientId),
    check('messages_role_check', sql`${t.role} IN ('user', 'pickle')`),
    index('messages_user_created_idx').on(t.userId, t.createdAt),
    index('messages_user_seq_idx').on(t.userId, t.seq),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id').references(() => messages.id),
    title: text('title'),
    status: text('status').notNull().default('queued'),
    errorCode: text('error_code'),
    // 대화 차례가 넘긴 것: 모델 이력과 아직 실행하지 않은 도구 호출. 작업이 끝나면 지운다.
    handoff: jsonb('handoff'),
    // 허락을 기다렸다 이어 갈 때 모델에 먼저 주는 이력과 진행 상태. 작업이 끝나면 지운다.
    resume: jsonb('resume'),
    /** 도는 작업에 온 취소·변경 말, 또는 마지막 답의 봉인(둘째 조각 명세 §4). */
    interrupt: jsonb('interrupt').$type<{ kind: 'cancel' | 'change'; texts: string[] } | { kind: 'sealed' }>(),
    queuedAt: ts('queued_at').notNull().defaultNow(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
    // 돌리는 worker 가 단계마다 갱신한다. 시작 정리는 이것이 오래된 작업만 끊긴 것으로 본다(worker 가 여럿이어도 남의 작업을 닫지 않게).
    heartbeatAt: ts('heartbeat_at'),
  },
  (t) => [
    check('tasks_status_check', sql`${t.status} IN ('queued', 'provisioning', 'running', 'awaiting_permission', 'succeeded', 'failed')`),
    index('tasks_user_status_idx').on(t.userId, t.status),
  ],
);

export const taskSteps = pgTable(
  'task_steps',
  {
    id: id(),
    taskId: uuid('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    tool: text('tool').notNull(),
    label: text('label').notNull(),
    input: jsonb('input'),
    outputRef: text('output_ref'),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [unique('task_steps_task_seq_key').on(t.taskId, t.seq)],
);

/** 사용자가 직접 말한 허락 예외. `no` 는 사용자별 번호. */
export const permissionRules = pgTable(
  'permission_rules',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    no: integer('no').notNull(),
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('permission_rules_user_no_key').on(t.userId, t.no)],
);

export type TakeoverResult = 'done' | 'dismissed' | 'timeout' | 'cancelled' | 'lost';

/** `kind='takeover'` 행의 `takeover`(넷째 조각 명세 §6). 시각은 DB 가 읽는 ISO 8601 이다. */
export interface TakeoverData {
  host: string;
  reason: string;
  /** 처음 넘겨받은 때. 비어 있으면 아직이다. */
  openedAt: string | null;
  /** 컨테이너를 더 켜 둘 수 없는 때. `hold_until` 의 상한. */
  capAt: string;
  /** 넘겨받거나 다시 붙을 때마다 올라간다. */
  session: number;
  result: TakeoverResult | null;
}

/** 직접 조작을 기다리던 화면이 닫혀 실패한 작업의 `tasks.error_code`. */
export const TAKEOVER_LOST_ERROR = 'takeover_lost';

/** `ask_permission` 한 번. 허락 카드 하나와 짝이다. */
export const permissionRequests = pgTable(
  'permission_requests',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
    // 모델의 도구 호출 id. 이어 갈 때 도구 결과를 이 id 로 붙인다.
    callId: text('call_id').notNull(),
    emoji: text('emoji').notNull(),
    title: text('title').notNull(),
    rows: jsonb('rows').notNull(),
    options: jsonb('options').notNull(),
    status: text('status').notNull().default('open'),
    optionId: text('option_id'),
    answerText: text('answer_text'),
    answeredBy: text('answered_by'),
    answeredAt: ts('answered_at'),
    holdUntil: ts('hold_until').notNull(),
    // 컨테이너를 내린 시각. 비어 있으면 컨테이너를 쥔 job 이 있거나 아직 안 내렸다.
    containerReleasedAt: ts('container_released_at'),
    // 'vault' 는 입력 대기(셋째 조각 명세 §8). `vault` 의 꼴은 `@pickle/vault` 의 `VaultRequestData`.
    kind: text('kind').notNull().default('permission'),
    vault: jsonb('vault'),
    // 'takeover' 는 직접 조작 대기(넷째 조각 명세 §6).
    takeover: jsonb('takeover').$type<TakeoverData>(),
    // 물을 때의 자율 수준. 이 열이 생기기 전의 행은 비어 있다.
    autonomy: text('autonomy'),
    // 이 답(구매 승인)을 결제에 쓴 것으로 본 때. 비어 있으면 아직이다.
    spentAt: ts('spent_at'),
    createdAt: createdAt(),
  },
  (t) => [
    check('permission_requests_status_check', sql`${t.status} IN ('open', 'answered')`),
    check('permission_requests_answered_by_check', sql`${t.answeredBy} IN ('button', 'chat', 'app')`),
    check('permission_requests_kind_check', sql`${t.kind} IN ('permission', 'vault', 'takeover')`),
    check('permission_requests_vault_pair', sql`(${t.kind} = 'vault') = (${t.vault} IS NOT NULL)`),
    check('permission_requests_takeover_pair', sql`(${t.kind} = 'takeover') = (${t.takeover} IS NOT NULL)`),
    uniqueIndex('permission_requests_open_task_key').on(t.taskId).where(sql`${t.status} = 'open'`),
    index('permission_requests_user_status_idx').on(t.userId, t.status),
    index('permission_requests_task_idx').on(t.taskId),
  ],
);

export const cards = pgTable(
  'cards',
  {
    id: id(),
    taskId: uuid('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id').references(() => messages.id),
    bundleRef: text('bundle_ref').notNull(),
    state: jsonb('state').notNull(),
    eventSeq: bigint('event_seq', { mode: 'number' }).notNull().default(0),
    // 허락 카드면 그 요청. 작업 카드는 비어 있고 작업당 하나다.
    requestId: uuid('request_id').unique().references(() => permissionRequests.id, { onDelete: 'cascade' }),
  },
  (t) => [uniqueIndex('cards_task_card_key').on(t.taskId).where(sql`${t.requestId} IS NULL`)],
);

export const artifacts = pgTable(
  'artifacts',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    objectKey: text('object_key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('artifacts_user_created_idx').on(t.userId, t.createdAt)],
);

export const events = pgTable(
  'events',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.seq] })],
);

/** 계정의 암호화 키(셋째 조각 명세 §10). 공개키만 둔다. */
export const vaultKeys = pgTable('vault_keys', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  keyId: text('key_id').notNull(),
  signPk: text('sign_pk').notNull(),
  logPk: text('log_pk').notNull(),
  accessUntil: ts('access_until'),
  createdAt: createdAt(),
});

export const vaultItems = pgTable(
  'vault_items',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    keyId: text('key_id').notNull(),
    kind: text('kind').notNull(),
    site: text('site'),
    username: text('username'),
    label: text('label'),
    sites: jsonb('sites').$type<string[]>(),
    allowPlain: boolean('allow_plain').notNull().default(false),
    cardLast4: text('card_last4'),
    cardExp: text('card_exp'),
    cardHolder: text('card_holder'),
    record: jsonb('record').notNull(),
    totpRecord: jsonb('totp_record'),
    bind: text('bind'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('vault_items_kind_check', sql`${t.kind} IN ('login', 'card', 'secret')`),
    uniqueIndex('vault_items_login_key').on(t.userId, t.site, t.username).where(sql`${t.kind} = 'login'`),
    index('vault_items_user_idx').on(t.userId),
  ],
);

/** 사용자가 확인한 카드 넣는 곳. */
export const vaultCardSites = pgTable(
  'vault_card_sites',
  {
    itemId: uuid('item_id').notNull().references(() => vaultItems.id, { onDelete: 'cascade' }),
    chain: text('chain').array().notNull(),
    bind: text('bind').notNull(),
    confirmedAt: ts('confirmed_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.chain] })],
);

/** 노드 메모리에 맡긴 값의 표시. 값은 없다. `id` 는 노드의 one-time id. */
export const vaultOneTime = pgTable(
  'vault_one_time',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
    keyId: text('key_id').notNull(),
    label: text('label').notNull(),
    site: text('site').notNull(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [index('vault_one_time_task_idx').on(t.taskId), index('vault_one_time_user_idx').on(t.userId)],
);

export const vaultLoginStates = pgTable(
  'vault_login_states',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    keyRecord: jsonb('key_record').notNull(),
    objectKey: text('object_key').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.domain] })],
);
