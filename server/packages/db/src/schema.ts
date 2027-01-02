import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** 저장한 화면 언어. 이 서버가 모르는 값(더 새 서버가 적은 것)은 영어로 읽는다(명세 21 §10). */
const screenLocale = customType<{ data: 'ko' | 'en' | 'ja' | 'zh-Hant' | 'tr'; driverData: string }>({
  dataType: () => 'text',
  fromDriver: (value) => (value === 'ko' || value === 'ja' || value === 'zh-Hant' || value === 'tr' ? value : 'en'),
});

/** 바깥 글 번호(명세 08 §10). `next_outside()` 가 쓴다(함수는 0023 마이그레이션). */
export const outsideSeq = pgSequence('outside_seq');

const id = () => uuid('id').primaryKey().defaultRandom();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();

// `@pickle/protocol` 의 피클끼리 대화 타입과 같다(db 는 protocol 에 기대지 않는다).
type ContactLevel = 'stranger' | 'acquaintance' | 'close' | 'all';
type FactCategory = 'general' | 'hobby' | 'schedule' | 'place' | 'health' | 'money' | 'relationship' | 'belief' | 'other';
type ErrandState = 'held' | 'active' | 'waiting_owner' | 'closed';
type ClosedReason = 'done' | 'agreed' | 'declined' | 'cancelled' | 'expired' | 'limit' | 'failed';
type PeerRow = { label: string; value: string };

export const users = pgTable('users', {
  id: id(),
  name: text('name'),
  birthDate: date('birth_date'),
  termsVersion: text('terms_version'),
  termsAgreedAt: ts('terms_agreed_at'),
  onboardingStep: text('onboarding_step').notNull().default('invite'),
  /** 광고성 정보 수신에 동의한 때. 동의하지 않았거나 거두었으면 null. */
  marketingConsentAt: ts('marketing_consent_at'),
  /** 휴대폰 캘린더의 동작별 「허용/먼저 묻기」. 연결 행이 없어 사람에게 둔다. */
  phoneActions: jsonb('phone_actions').$type<Record<string, 'allow' | 'ask'>>().notNull().default({}),
  // 사용자별 이벤트 순번. appendEvent 가 한 트랜잭션에서 올린다.
  lastEventSeq: bigint('last_event_seq', { mode: 'number' }).notNull().default(0),
  notifyTaskDone: boolean('notify_task_done').notNull().default(true),
  /** 알림 설정 「(피클)하고 다른 피클의 대화」. */
  notifyPeer: boolean('notify_peer').notNull().default(true),
  /** 「새 친구 요청」·「친구 요청 수락됨」(명세 21 §6). */
  notifyFriendRequest: boolean('notify_friend_request').notNull().default(true),
  notifyFriendAccept: boolean('notify_friend_accept').notNull().default(true),
  /** 「추천에 나 보이기」·「생일을 친구에게 보이기」. null 이면 나이에 따른 기본값이다(명세 21 §16.16). */
  suggestMe: boolean('suggest_me'),
  birthdayVisible: boolean('birthday_visible'),
  /** 피클과의 대화 알림(명세 21 §16.1). 끄면 대화에 올라온 글의 알림을 보내지 않는다. 허락·입력 요청은 간다. */
  notifyChat: boolean('notify_chat').notNull().default(true),
  /** 「피클 개선에 함께하기」(명세 21 §16.23). 기본 꺼짐. */
  improveOptIn: boolean('improve_opt_in').notNull().default(false),
  /** 조용한 시간(명세 21 §16.21). 사용자 시간대의 시(0~23). 끄면 밤에도 바로 알린다. */
  /** 먼저 말하기의 갈래별 끄기와 다시 켠 때, 특정 대상 끄기(명세 22 §9). */
  proactiveOff: jsonb('proactive_off').$type<Record<string, { off?: true; since?: string }>>().notNull().default({}),
  proactiveMutes: jsonb('proactive_mutes').$type<Array<{ type: 'sender' | 'word' | 'ad'; value: string }>>().notNull().default([]),
  quietOn: boolean('quiet_on').notNull().default(true),
  quietFrom: integer('quiet_from').notNull().default(23),
  quietTo: integer('quiet_to').notNull().default(8),
  // 「작업 진행」 알림(명세 20 §3).
  notifyProgress: boolean('notify_progress').notNull().default(true),
  /** 말하는 쪽에 들어가는 것(사실·연락처·말하지 않는 것)이 바뀌면 오른다. 만든 말은 이 값이 같을 때만 보낸다(명세 05 §5). */
  shareVersion: integer('share_version').notNull().default(0),
  /** 앱이 `X-Time-Zone` 으로 알려 주는 시간대(명세 06 §11). */
  timezone: text('timezone').notNull().default('Asia/Seoul'),
  /** 앱이 `Accept-Language` 로 알려 주는 화면 언어. 서버가 만드는 글을 이 언어로 낸다(명세 16 §10). */
  locale: screenLocale('locale').notNull().default('ko'),
  briefingState: text('briefing_state').$type<'due' | 'offered' | 'created' | 'removed'>(),
  /** 「티켓 자동 사용」(명세 21 §3). */
  ticketAuto: boolean('ticket_auto').notNull().default(false),
  createdAt: createdAt(),
  /** 앱이 채팅을 마지막으로 띄운 때(명세 11 §11). */
  chatSeenAt: ts('chat_seen_at'),
  /** 아래 여섯은 명세 16. `country` 는 ISO 3166-1 두 글자. */
  country: text('country'),
  deletingAt: ts('deleting_at'),
  /** 정지한 때. null 이면 정지가 아니다. */
  suspendedAt: ts('suspended_at'),
  /** 앱에 그대로 보이는 까닭. null 이면 앱의 기본 문구. */
  suspensionReason: text('suspension_reason'),
  /** 지운 사용자가 남에게 남긴 것을 이어받는 묘비 사용자다. */
  deletedAt: ts('deleted_at'),
  /** 「모든 알림」. */
  notifyAll: boolean('notify_all').notNull().default(true),
  /** 초대로 이어진 사람의 기본 공개 범위. */
  inviteLevel: text('invite_level').$type<ContactLevel>().notNull().default('stranger'),
  /** 주소록에서 온 사람의 기본 공개 범위. */
  phonebookLevel: text('phonebook_level').$type<ContactLevel>().notNull().default('stranger'),
  /** 피클끼리 대화에서 휴대폰 연락처를 말해도 되는지. */
  phoneContactsShare: text('phone_contacts_share').$type<'never' | 'by_level'>().notNull().default('never'),
}, (t) => [
  check('users_phone_contacts_share_check', sql`${t.phoneContactsShare} IN ('never', 'by_level')`),
  check('users_default_level_check', sql`${t.inviteLevel} IN ('stranger', 'acquaintance', 'close', 'all') AND ${t.phonebookLevel} IN ('stranger', 'acquaintance', 'close', 'all')`),
]);

/** 없앤 접속 코드 로그인의 신원. 옛 DB 에 행이 남아 있다. */
export const SELF_PROVIDER = 'self';

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
    /** 처음 로그인한 발급자의 issuer. 이 열이 생기기 전의 행은 다음 로그인에 채운다. */
    issuer: text('issuer'),
  },
  (t) => [unique('auth_identities_provider_subject_key').on(t.provider, t.subject), index('auth_identities_user_idx').on(t.userId)],
);

export const invites = pgTable(
  'invites',
  {
    id: id(),
    codeHash: text('code_hash').notNull().unique(),
    createdBy: text('created_by'),
    /** 쓴 사람. 지운 계정은 비므로 「쓰였는지」는 `used_at` 으로 본다. */
    usedBy: uuid('used_by').references(() => users.id, { onDelete: 'set null' }),
    usedAt: ts('used_at'),
    /** 초대 링크를 만든 사용자. 운영자가 발급한 코드는 null. */
    inviterUserId: uuid('inviter_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** null 이면 만료가 없다. */
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('invites_inviter_idx').on(t.inviterUserId)],
);

export const authFlows = pgTable('auth_flows', {
  state: text('state').primaryKey(),
  nonce: text('nonce').notNull(),
  codeVerifier: text('code_verifier').notNull(),
  /** 흐름을 시작한 발급자 이름(`OIDC_PROVIDERS`). */
  provider: text('provider'),
  /** 앱의 로그인 흐름만 갖는다. */
  appChallenge: text('app_challenge'),
  /** 관리자 로그인 흐름의 표시: 흐름을 시작한 브라우저가 가진 값의 SHA-256(명세 24). */
  adminBrowser: text('admin_browser'),
  inviteId: uuid('invite_id').references(() => invites.id),
  /** 앱이 알려 준 플랫폼. 없으면 안드로이드다. */
  platform: text('platform').$type<'android' | 'ios'>(),
  expiresAt: ts('expires_at').notNull(),
}, (t) => [check('auth_flows_kind_check', sql`(${t.appChallenge} IS NULL) <> (${t.adminBrowser} IS NULL)`)]);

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
    // 앱의 「작업 진행」 채널이 켜져 있다고 알린 기기.
    taskProgress: boolean('task_progress').notNull().default(false),
    /** `ios` 면 푸시에 APNs 값을 싣는다. null 은 안드로이드다(명세 13 「푸시」). */
    platform: text('platform').$type<'ios' | 'android'>(),
    lastSeenAt: ts('last_seen_at'),
    /** 지금 계정이 이 기기에서 처음 로그인한 때. null 은 이 열이 생기기 전의 기기다. */
    signedInAt: ts('signed_in_at'),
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
    /** 만든 로그인 방식(명세 09 §8). null 은 이 열이 생기기 전의 세션이다. */
    method: text('method').$type<'oidc' | 'password' | 'phone' | 'passkey'>(),
    /** 본인이 로그아웃한 것이 아닐 때의 까닭(명세 21 §16.26). 그 기기의 갱신에 답할 때 쓴다. */
    endReason: text('end_reason').$type<'remote' | 'limit' | 'protection'>(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const pickles = pgTable('pickles', {
  id: id(),
  userId: uuid('user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name'),
  autonomy: text('autonomy'),
  readyAt: ts('ready_at'),
  /** 남에게 알려 주는 ID. 처음 볼 때 만든다. */
  contactId: text('contact_id').unique(),
  /** 통화 목소리(합성 어댑터의 id). null 이면 기본 목소리. */
  voice: text('voice'),
  /** 말투(명세 16 §9). */
  speechStyle: text('speech_style').$type<'polite' | 'casual'>().notNull().default('polite'),
  /** 모습(명세 19 §2). null 이면 기본 모습. */
  look: jsonb('look'),
}, (t) => [
  check('pickles_autonomy_check', sql`${t.autonomy} IN ('ask_always', 'ask_irreversible', 'ask_when_needed')`),
  check('pickles_speech_style_check', sql`${t.speechStyle} IN ('polite', 'casual')`),
]);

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
    // 명세 08 §10: 이 말을 모델에 다시 실으면 그 일에 켜는 표시. 앱에는 보내지 않는다.
    tainted: boolean('tainted').notNull().default(false),
    /** 실린 바깥 글 가운데 가장 새것을 읽은 때(ms). 폰이 어디까지 풀었는지 센다(명세 08 §10). */
    outsideAt: bigint('outside_at', { mode: 'number' }),
    /** 개선용 표본에 담아도 되는 답: 연결한 계정·휴대폰·기억·금고를 읽지 않고 지었다(명세 21 §16.23). 모르면 거짓. */
    sampleOk: boolean('sample_ok').notNull().default(false),
    /** 답장이 고른 말(명세 18 §5). 같은 사용자의 말이다. */
    replyTo: uuid('reply_to').references((): AnyPgColumn => messages.id, { onDelete: 'set null' }),
    /** 되돌린 때(명세 18 §5). 있으면 대화에 보이지 않는다: 읽는 곳은 모두 `notRewound` 를 둔다. */
    rewoundAt: ts('rewound_at'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('messages_user_client_key').on(t.userId, t.clientId),
    check('messages_role_check', sql`${t.role} IN ('user', 'pickle')`),
    index('messages_user_created_idx').on(t.userId, t.createdAt),
    index('messages_user_seq_idx').on(t.userId, t.seq),
    index('messages_reply_to_idx').on(t.replyTo).where(sql`${t.replyTo} IS NOT NULL`),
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
    /** 상대의 부탁으로 만든 작업의 용건(명세 05 §8). 용건이 지워져도 작업 기록은 남는다. */
    peerErrandId: uuid('peer_errand_id').references((): AnyPgColumn => peerErrands.id, { onDelete: 'set null' }),
    // 허락을 기다렸다 이어 갈 때 모델에 먼저 주는 이력과 진행 상태. 작업이 끝나면 지운다.
    resume: jsonb('resume'),
    /** 도는 작업에 온 취소·변경 말, 또는 마지막 답의 봉인(둘째 조각 명세 §4). */
    /** 예약 실행이 만든 작업이면 그 실행. */
    scheduleRunId: uuid('schedule_run_id').references((): AnyPgColumn => scheduleRuns.id, { onDelete: 'set null' }),
    /** 통화 중에 맡긴 작업이면 그 통화(명세 07 §7). */
    fromCallId: uuid('from_call_id').references((): AnyPgColumn => calls.id, { onDelete: 'set null' }),
    /** 먼저 말하기의 제안에서 시작했거나 그것을 이은 작업(명세 22 §4). 허락은 통화에서 시작한 작업과 같다. */
    fromSuggestion: boolean('from_suggestion').notNull().default(false),
    /** 화면에서 취소를 요청한 때와 취소로 닫은 때(명세 16 §5). */
    cancelRequestedAt: ts('cancel_requested_at'),
    cancelledAt: ts('cancelled_at'),
    /** 「이번 일에만」 말해도 된다고 한 사용자의 말(명세 16 §3). */
    allowQuote: text('allow_quote'),
    interrupt: jsonb('interrupt').$type<{ kind: 'cancel' | 'change'; texts: string[] } | { kind: 'sealed' }>(),
    /** `pc-task` 큐에서 도는 작업(명세 08 §14). 서버 컴퓨터 칸을 쓰지 않는다. */
    pcTask: boolean('pc_task').notNull().default(false),
    /** 이 작업을 끝까지 잇는 작업 엔진(명세 12 §2). 처음 집는 job 이 적는다. 비면 아직 집지 않았거나 앞 버전이 돌리던 것이다. */
    engine: text('engine'),
    /** MCP 서버의 OAuth 를 끝내는 연결 작업이면 그 서버(명세 23 §6). 도구를 좁히고 화면을 넘겨주지 않는 기준이다. */
    mcpServerId: text('mcp_server_id'),
    /** 이 작업이 쓰기로 한 PC. 한 번 정하면 바꾸지 않는다(명세 08 §12). */
    pcId: uuid('pc_id').references((): AnyPgColumn => pcs.id, { onDelete: 'set null' }),
    /** PC 가 바깥 글을 읽었다고 답한 적이 있다. */
    tainted: boolean('tainted').notNull().default(false),
    /** 「PC 파일 읽음」(명세 08 §10): 이 일이 `pc_list`·`pc_read`·`pc_search`·`pc_run` 의 결과나 창의 내용을 받았다. */
    pcRead: boolean('pc_read').notNull().default(false),
    outsideAt: bigint('outside_at', { mode: 'number' }),
    /** 이 작업의 답과 기록을 개선용 표본에 담아도 된다. `messages.sample_ok` 와 같은 조건이다. */
    sampleOk: boolean('sample_ok').notNull().default(false),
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
    /** 명세 08 §10. 켜기만 한다. */
    tainted: boolean('tainted').notNull().default(false),
    outsideAt: bigint('outside_at', { mode: 'number' }),
    /** 비밀번호를 다시 정해 멈춘 때(명세 09 §5). 있으면 프롬프트에 싣지 않는다. 앱에서 다시 켠다. */
    pausedAt: ts('paused_at'),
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
/** `permission_requests.pc`: PC 를 기다리는 까닭. */
export type PcWaitData =
  | { type: 'pick'; choices: Array<{ optionId: string; pcId: string }> }
  | { type: 'offline'; pcId: string }
  | { type: 'takeover'; pcId: string }
  /** 화면을 다루다 멈췄다: 사용자가 만졌거나(`busy`) PC 가 잠겼다(`locked`). `typed` 는 멈추기 전에 적은 글자 수. */
  | { type: 'busy' | 'locked'; pcId: string; typed?: number }
  | {
      type: 'approve';
      /** 앱의 고정 화면이 그리고 서명하는 값(`PcApprovalRequest`). 원문 그대로 두고, 답이 오면 가린 값으로 바꾼다. */
      request: { pcId: string; taskId: string; seq: number; tool: string; input: Record<string, unknown>; folder: string; reasons: string[]; nonce: string; expiresAt: number; outside?: number; targets?: Array<{ tab: number; title: string; url: string }>; screen?: object };
      /** 「피클의 설명」. */
      explain?: string;
      /** 앱이 보낸 서명. */
      signature?: string;
    };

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
    // 고르기 카드(명세 20 §2): 허락 카드 모양이지만 고른 것은 어떤 허락도 아니다.
    choice: boolean('choice').notNull().default(false),
    // 'vault' 는 입력 대기(셋째 조각 명세 §8). `vault` 의 꼴은 `@pickle/vault` 의 `VaultRequestData`.
    kind: text('kind').notNull().default('permission'),
    vault: jsonb('vault'),
    // 'takeover' 는 직접 조작 대기(넷째 조각 명세 §6).
    takeover: jsonb('takeover').$type<TakeoverData>(),
    // 넘겨받기를 만들 때의 직접 조작 시간(명세 24). 이 열이 생기기 전의 행은 비어 있다.
    takeoverDriveSeconds: integer('takeover_drive_seconds'),
    // 'pc' 는 PC 고르기·꺼짐·명령 승인 대기(명세 08 §12).
    pc: jsonb('pc').$type<PcWaitData>(),
    // 물을 때의 자율 수준. 이 열이 생기기 전의 행은 비어 있다.
    autonomy: text('autonomy'),
    // 이 답(구매 승인)을 결제에 쓴 것으로 본 때. 비어 있으면 아직이다.
    spentAt: ts('spent_at'),
    // 구매 승인이 묶인 사이트와 그 승인으로 누른 결제 버튼.
    press: jsonb('press').$type<{ site: string | null; presses: Array<{ button: string; host: string; step?: boolean }>; moved?: boolean; wallet?: 'approved' | 'declined' | 'timeout' }>(),
    createdAt: createdAt(),
  },
  (t) => [
    check('permission_requests_status_check', sql`${t.status} IN ('open', 'answered')`),
    check('permission_requests_answered_by_check', sql`${t.answeredBy} IN ('button', 'chat', 'app', 'expired')`),
    check('permission_requests_kind_check', sql`${t.kind} IN ('permission', 'vault', 'takeover', 'pc')`),
    check('permission_requests_vault_pair', sql`(${t.kind} = 'vault') = (${t.vault} IS NOT NULL)`),
    check('permission_requests_pc_pair', sql`(${t.kind} = 'pc') = (${t.pc} IS NOT NULL)`),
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
    /** 카드의 주인. 소유 확인은 이 열만 본다. */
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    // 작업·용건·확인 카드(action)·브리핑 실행 가운데 하나만. 화면 카드는 주인 없이 사용자에게만 속한다.
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
    peerErrandId: uuid('peer_errand_id').references((): AnyPgColumn => peerErrands.id, { onDelete: 'cascade' }),
    actionId: uuid('action_id').references((): AnyPgColumn => pendingActions.id, { onDelete: 'cascade' }),
    briefingRunId: uuid('briefing_run_id').references((): AnyPgColumn => scheduleRuns.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id').references(() => messages.id),
    bundleRef: text('bundle_ref').notNull(),
    /** 한국어 원문. 앱에 낼 때 `users.locale` 로 옮긴다(명세 16 §10). */
    state: jsonb('state').notNull(),
    /** 쓰지 않는다. */
    locale: text('locale').notNull().default('ko'),
    eventSeq: bigint('event_seq', { mode: 'number' }).notNull().default(0),
    // 허락 카드면 그 요청. 작업 카드는 비어 있고 작업당 하나다.
    requestId: uuid('request_id').unique().references(() => permissionRequests.id, { onDelete: 'cascade' }),
  },
  (t) => [
    uniqueIndex('cards_task_card_key').on(t.taskId).where(sql`${t.requestId} IS NULL`),
    check('cards_owner_check', sql`num_nonnulls(${t.taskId}, ${t.peerErrandId}, ${t.actionId}, ${t.briefingRunId}) = CASE WHEN ${t.bundleRef} LIKE 'screen-card@%' THEN 0 ELSE 1 END`),
    // 용건 하나에 주인마다 번들 이름별로 하나.
    uniqueIndex('cards_peer_card_key').on(t.peerErrandId, t.userId, sql`split_part(${t.bundleRef}, '@', 1)`).where(sql`${t.peerErrandId} IS NOT NULL`),
    index('cards_user_idx').on(t.userId),
    // 브리핑을 보낼 때마다 「이 실행의 카드가 있나」를 본다.
    index('cards_briefing_run_idx').on(t.briefingRunId).where(sql`${t.briefingRunId} IS NOT NULL`),
  ],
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
    /** 명세 08 §10. 켜기만 한다. */
    tainted: boolean('tainted').notNull().default(false),
    pcRead: boolean('pc_read').notNull().default(false),
    /** 아래 다섯은 명세 15. 올린 첨부는 보낸 말에 한 번만 붙는다. */
    messageId: uuid('message_id').references(() => messages.id, { onDelete: 'set null' }),
    /** 올리기의 멱등 키. */
    clientId: text('client_id'),
    deletedAt: ts('deleted_at'),
    thumbnailKey: text('thumbnail_key'),
    extractedKey: text('extracted_key'),
    /** 저장해 둔 뽑은 글의 크기. 사용자 용량에 센다(명세 15 §3.2). */
    extractedBytes: bigint('extracted_bytes', { mode: 'number' }).notNull().default(0),
    /** 문제 신고에 붙인 스크린샷·녹화(명세 16 §10). 말에 붙지 않아도 지우지 않는다. */
    reportId: uuid('report_id').references(() => reports.id, { onDelete: 'set null' }),
    /** 피클이 만든 문서의 `content`(명세 18 §3). */
    document: jsonb('document'),
    /** 파일 검사 결과(명세 21 §16.5). 비었으면 검사하지 않았다. */
    scan: text('scan', { enum: ['clean', 'flagged'] }),
    /** 브라우저로 받은 파일의 출처 호스트(명세 21 §16.18). */
    source: text('source'),
    createdAt: createdAt(),
  },
  (t) => [
    index('artifacts_user_created_idx').on(t.userId, t.createdAt),
    uniqueIndex('artifacts_user_client_key').on(t.userId, t.clientId).where(sql`${t.clientId} IS NOT NULL`),
    index('artifacts_message_idx').on(t.messageId),
  ],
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
  /** 지금 키를 옮겨 간 마지막 기기(명세 13). */
  takenByModel: text('taken_by_model'),
  takenAt: ts('taken_at'),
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
    cardZip: text('card_zip'),
    record: jsonb('record').notNull(),
    totpRecord: jsonb('totp_record'),
    bind: text('bind'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('vault_items_kind_check', sql`${t.kind} IN ('login', 'card', 'secret', 'info')`),
    uniqueIndex('vault_items_login_key').on(t.userId, t.site, t.username).where(sql`${t.kind} = 'login'`),
    index('vault_items_user_idx').on(t.userId),
  ],
);

/** 사용자가 확인한 넣는 곳: 카드, 그리고 같은 서비스의 다른 사이트에 쓰는 로그인. */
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
    /** 사이트 없이 맡긴 값은 작업에도 묶지 않는다(둘 다 `null`). */
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'cascade' }),
    keyId: text('key_id').notNull(),
    label: text('label').notNull(),
    site: text('site'),
    /** 사이트 없는 값을 넣어도 된다고 사용자가 서명한 곳. */
    confirmed: jsonb('confirmed').$type<Array<{ chain: string[]; bind: string }>>().notNull().default([]),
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

// --- 피클끼리 대화(명세 05 §11) ---

const userRef = (name: string) => uuid(name).notNull().references(() => users.id, { onDelete: 'cascade' });

/** 아이폰 잠금 화면 현황(Live Activity) 하나를 푸시로 고칠 토큰(명세 21 §10). `key` 는 작업이나 통화의 id. */
export const liveActivities = pgTable(
  'live_activities',
  {
    deviceId: uuid('device_id').notNull().references(() => devices.id, { onDelete: 'cascade' }),
    userId: userRef('user_id'),
    key: text('key').notNull(),
    token: text('token').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.deviceId, t.key] }), index('live_activities_user_idx').on(t.userId, t.key)],
);

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    userId: userRef('user_id'),
    peerUserId: userRef('peer_user_id'),
    alias: text('alias').notNull(),
    level: text('level').$type<ContactLevel>().notNull().default('stranger'),
    note: text('note').notNull().default(''),
    muted: boolean('muted').notNull().default(false),
    /** 주소록의 번호로 자동 추가했다(명세 17 §5). `alias` 는 상대의 공개 이름이고 읽을 때 주소록 이름을 쓴다. */
    fromPhonebook: boolean('from_phonebook').notNull().default(false),
    /** 사용자가 단계·당부·별명·알림을 바꿨다. 주소록을 끊어도 남긴다(§6). */
    touched: boolean('touched').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique('contacts_user_peer_key').on(t.userId, t.peerUserId),
    check('contacts_level_check', sql`${t.level} IN ('stranger', 'acquaintance', 'close', 'all')`),
    check('contacts_self_check', sql`${t.userId} <> ${t.peerUserId}`),
    index('contacts_peer_idx').on(t.peerUserId),
  ],
);

/**
 * 친구 요청(명세 21 §6). 순서 없는 두 사람마다 한 줄이고 연락처 쌍 잠금 안에서만 만들고 수락한다.
 * `pending` 이어도 요청한 쪽이 상대를 지웠거나 받는 쪽이 이미 추가·차단했으면 보이지 않는다.
 */
export const friendRequests = pgTable(
  'friend_requests',
  {
    id: id(),
    fromUserId: userRef('from_user_id'),
    toUserId: userRef('to_user_id'),
    state: text('state').$type<'pending' | 'accepted' | 'declined' | 'withdrawn'>().notNull().default('pending'),
    /** 마지막으로 「새 친구 요청」을 알린 때. */
    notifiedAt: ts('notified_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('friend_requests_pair_key').on(sql`least(${t.fromUserId}, ${t.toUserId})`, sql`greatest(${t.fromUserId}, ${t.toUserId})`),
    index('friend_requests_to_idx').on(t.toUserId, t.state),
    check('friend_requests_state_check', sql`${t.state} IN ('pending', 'accepted', 'declined', 'withdrawn')`),
    check('friend_requests_self_check', sql`${t.fromUserId} <> ${t.toUserId}`),
  ],
);

/** 넘긴 추천 친구(명세 21 §16.16). */
export const dismissedSuggestions = pgTable(
  'dismissed_suggestions',
  { id: id(), userId: userRef('user_id'), peerUserId: userRef('peer_user_id'), createdAt: createdAt() },
  (t) => [unique('dismissed_suggestions_user_peer_key').on(t.userId, t.peerUserId)],
);

export const blocks = pgTable(
  'blocks',
  { id: id(), userId: userRef('user_id'), peerUserId: userRef('peer_user_id'), createdAt: createdAt() },
  (t) => [unique('blocks_user_peer_key').on(t.userId, t.peerUserId)],
);

/** 용건 하나. 상태 전이는 `@pickle/events` 의 용건 서비스만 한다. */
export const peerErrands = pgTable(
  'peer_errands',
  {
    id: id(),
    requesterId: userRef('requester_id'),
    responderId: userRef('responder_id'),
    /** 요청자가 채팅에서 말한 것의 인용. */
    quote: text('quote').notNull(),
    state: text('state').$type<ErrandState>().notNull(),
    closedReason: text('closed_reason').$type<ClosedReason>(),
    turnUserId: uuid('turn_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** 마지막 말의 번호. */
    n: integer('n').notNull().default(0),
    /** 큐에 넣은 횟수. job id 에 쓴다. */
    step: integer('step').notNull().default(0),
    modelMessages: integer('model_messages').notNull().default(0),
    failures: integer('failures').notNull().default(0),
    retryAt: ts('retry_at'),
    /** 차단당한 쪽이 연 용건. 연결돼도 전하지 않는다. */
    noRedeliver: boolean('no_redeliver').notNull().default(false),
    /** 24시간 무답 알림을 보낸 때. */
    remindedAt: ts('reminded_at'),
    createdAt: createdAt(),
    /** `waiting_owner` 가 만료되는 때. */
    waitUntil: ts('wait_until'),
    /** 아래는 명세 16. 이름·넣어두기·지우기는 쪽마다 따로다. */
    requesterTitle: text('requester_title'),
    responderTitle: text('responder_title'),
    requesterArchivedAt: ts('requester_archived_at'),
    responderArchivedAt: ts('responder_archived_at'),
    requesterDeletedAt: ts('requester_deleted_at'),
    responderDeletedAt: ts('responder_deleted_at'),
    /** 요청자가 「이번 일에만」 말해도 된다고 한 말. */
    allowQuote: text('allow_quote'),
    /** 끝난 때. 이 칸이 생기기 전에 끝난 용건은 비어 있다. */
    closedAt: ts('closed_at'),
    /** 이어 부탁한 용건의 앞 용건(명세 21 §4). */
    followsErrandId: uuid('follows_errand_id').references((): AnyPgColumn => peerErrands.id, { onDelete: 'set null' }),
  },
  (t) => [
    check('peer_errands_state_check', sql`${t.state} IN ('held', 'active', 'waiting_owner', 'closed')`),
    check('peer_errands_reason_check', sql`${t.closedReason} IN ('done', 'agreed', 'declined', 'cancelled', 'expired', 'limit', 'failed')`),
    check('peer_errands_closed_pair', sql`(${t.state} = 'closed') = (${t.closedReason} IS NOT NULL)`),
    index('peer_errands_requester_idx').on(t.requesterId, t.createdAt),
    index('peer_errands_responder_idx').on(t.responderId, t.createdAt),
    index('peer_errands_state_idx').on(t.state),
  ],
);

const errandRef = () => uuid('errand_id').notNull().references(() => peerErrands.id, { onDelete: 'cascade' });

export const peerMessages = pgTable(
  'peer_messages',
  {
    id: id(),
    errandId: errandRef(),
    n: integer('n').notNull(),
    senderId: userRef('sender_id'),
    kind: text('kind').$type<'model' | 'fixed'>().notNull(),
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('peer_messages_errand_n_key').on(t.errandId, t.n), check('peer_messages_kind_check', sql`${t.kind} IN ('model', 'fixed')`)],
);

export const peerQuestions = pgTable(
  'peer_questions',
  {
    id: id(),
    errandId: errandRef(),
    /** 답할 주인. */
    userId: userRef('user_id'),
    question: text('question').notNull(),
    answer: text('answer'),
    /** `declined` 는 「답하지 않기」. */
    status: text('status').$type<'open' | 'answered' | 'declined' | 'void' | 'expired'>().notNull().default('open'),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    check('peer_questions_status_check', sql`${t.status} IN ('open', 'answered', 'declined', 'void', 'expired')`),
    index('peer_questions_errand_idx').on(t.errandId),
    index('peer_questions_user_status_idx').on(t.userId, t.status),
  ],
);

export const peerProposals = pgTable(
  'peer_proposals',
  {
    id: id(),
    errandId: errandRef(),
    version: integer('version').notNull(),
    kind: text('kind').$type<'appointment' | 'action'>().notNull(),
    /** 부탁이면 해 줄 사람(응답자). 약속은 비어 있다. */
    targetUserId: uuid('target_user_id').references(() => users.id, { onDelete: 'cascade' }),
    startsAt: ts('starts_at'),
    place: text('place'),
    memo: text('memo'),
    rows: jsonb('rows').$type<PeerRow[]>(),
    requesterAnswer: text('requester_answer').$type<'approve' | 'reject'>(),
    responderAnswer: text('responder_answer').$type<'approve' | 'reject'>(),
    /** 거절하며 덧붙인 말. */
    rejectText: text('reject_text'),
    status: text('status').$type<'open' | 'agreed' | 'rejected' | 'void' | 'expired' | 'cancelled'>().notNull().default('open'),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
    cancelledAt: ts('cancelled_at'),
    cancelledBy: uuid('cancelled_by').references(() => users.id, { onDelete: 'set null' }),
    /** 그 쪽이 상대를 삭제·차단해 주 대화에서 빠진 때. */
    requesterHiddenAt: ts('requester_hidden_at'),
    responderHiddenAt: ts('responder_hidden_at'),
  },
  (t) => [
    unique('peer_proposals_errand_version_key').on(t.errandId, t.version),
    check('peer_proposals_kind_check', sql`${t.kind} IN ('appointment', 'action')`),
    check('peer_proposals_status_check', sql`${t.status} IN ('open', 'agreed', 'rejected', 'void', 'expired', 'cancelled')`),
    check('peer_proposals_shape_check', sql`CASE WHEN ${t.kind} = 'appointment' THEN ${t.startsAt} IS NOT NULL ELSE ${t.rows} IS NOT NULL AND ${t.targetUserId} IS NOT NULL END`),
  ],
);

/** 상대가 일으킨 하루 사용량(명세 05 §9). `day` 는 한국 시간 날짜. */
export const peerUsage = pgTable(
  'peer_usage',
  {
    userId: userRef('user_id'),
    peerUserId: userRef('peer_user_id'),
    day: date('day').notNull(),
    modelTurns: integer('model_turns').notNull().default(0),
    alerts: integer('alerts').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.peerUserId, t.day] })],
);

export const facts = pgTable(
  'facts',
  {
    id: id(),
    userId: userRef('user_id'),
    text: text('text').notNull(),
    category: text('category').$type<FactCategory>().notNull(),
    minLevel: text('min_level').$type<ContactLevel>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check('facts_category_check', sql`${t.category} IN ('general', 'hobby', 'schedule', 'place', 'health', 'money', 'relationship', 'belief', 'other')`),
    check('facts_level_check', sql`${t.minLevel} IN ('stranger', 'acquaintance', 'close', 'all')`),
    check('facts_sensitive_check', sql`${t.category} IN ('general', 'hobby', 'schedule', 'place') OR ${t.minLevel} = 'all'`),
    index('facts_user_idx').on(t.userId),
  ],
);

export const neverItems = pgTable(
  'never_items',
  /** `builtin` 은 기본 줄(명세 21 §5). 사람마다 하나이고 지우면 다시 넣지 않는다. */
  {
    id: id(),
    userId: userRef('user_id'),
    text: text('text').notNull(),
    builtin: boolean('builtin').notNull().default(false),
    /** 이 사람에게만 말하지 않는 줄(명세 21 §16.15). null 이면 누구에게도. 연락처를 지우면 함께 지워진다. */
    contactId: uuid('contact_id').references((): AnyPgColumn => contacts.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [index('never_items_user_idx').on(t.userId), uniqueIndex('never_items_builtin_idx').on(t.userId).where(sql`${t.builtin}`)],
);

// --- 연결·예약·브리핑·둘러보기(명세 06 §11) ---

export const connectFlows = pgTable('connect_flows', {
  state: text('state').primaryKey(),
  userId: userRef('user_id'),
  sessionId: uuid('session_id').notNull(),
  /** 다시 연결이면 그 연결. */
  connectionId: uuid('connection_id').references((): AnyPgColumn => connections.id, { onDelete: 'cascade' }),
    /** 동의 화면의 서비스. 네이버 흐름은 `appChallenge` 로 안다. */
    provider: text('provider').$type<'google' | 'microsoft'>().notNull().default('google'),
  codeVerifier: text('code_verifier').notNull(),
  appChallenge: text('app_challenge').notNull(),
  platform: text('platform').$type<'android' | 'ios'>(),
  code: text('code'),
  ticket: text('ticket').unique(),
  expiresAt: ts('expires_at').notNull(),
});

/** 금융 계좌 연결(읽기, 명세 21 §16.36). 거래는 받아 두지 않고 물을 때마다 업체에서 읽는다. */
export const financeConnections = pgTable(
  'finance_connections',
  {
    id: id(),
    userId: userRef('user_id'),
    provider: text('provider').notNull(),
    itemId: text('item_id').notNull(),
    institution: text('institution').notNull(),
    keyRecord: jsonb('key_record').notNull(),
    status: text('status').$type<'connected' | 'reconnect' | 'disconnecting'>().notNull().default('connected'),
    /** 이름·종류·끝 네 자리. */
    accounts: jsonb('accounts').$type<Array<{ id: string; name: string; kind: 'bank' | 'card' | 'investment'; last4: string }>>().notNull(),
    peerShare: text('peer_share').$type<'never' | 'by_level'>().notNull().default('never'),
    /** 끊기를 마지막으로 시도한 때. */
    unlinkAt: ts('unlink_at'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('finance_connections_item_key').on(t.userId, t.provider, t.itemId),
    check('finance_connections_status_check', sql`${t.status} IN ('connected', 'reconnect', 'disconnecting')`),
    check('finance_connections_peer_share_check', sql`${t.peerShare} IN ('never', 'by_level')`),
  ],
);

/** 업체의 연결 화면에 가 있는 동안. 연결은 시작한 세션이 `ticket` 을 가져와야 생긴다. */
export const financeFlows = pgTable('finance_flows', {
  state: text('state').primaryKey(),
  userId: userRef('user_id'),
  sessionId: uuid('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  appChallenge: text('app_challenge').notNull(),
  platform: text('platform').$type<'android' | 'ios'>(),
  code: text('code'),
  ticket: text('ticket').unique(),
  expiresAt: ts('expires_at').notNull(),
});

export const connections = pgTable(
  'connections',
  {
    id: id(),
    userId: userRef('user_id'),
    provider: text('provider').$type<'google' | 'microsoft' | 'naver'>().notNull(),
    accountEmail: text('account_email').notNull(),
    accountKey: text('account_key').notNull().unique(),
    mailOn: boolean('mail_on').notNull().default(false),
    calendarOn: boolean('calendar_on').notNull().default(false),
    /** 드라이브를 쓰는가(명세 21 §16.35). */
    driveOn: boolean('drive_on').notNull().default(false),
    granted: jsonb('granted'),
    keyRecord: jsonb('key_record'),
    bind: text('bind'),
    status: text('status').$type<'connected' | 'reconnect' | 'disconnecting'>().notNull().default('connected'),
    cursors: jsonb('cursors'),
    nextSyncAt: ts('next_sync_at'),
    /** 자동화의 메일·일정 확인 임대(명세 11 §5). 커서는 연결의 것이라 연결마다 하나다. */
    watchLeaseUntil: ts('watch_lease_until'),
    /** 먼저 말하기의 다음 확인 때와 보기 시작한 때(명세 22 §4). */
    nextWatchAt: ts('next_watch_at'),
    nextCalendarWatchAt: ts('next_calendar_watch_at'),
    proactiveSince: ts('proactive_since'),
    /** 이 앱에서 안 것을 상대에게 말하는가(명세 18 §8). */
    peerShare: text('peer_share').$type<'never' | 'by_level'>().notNull().default('never'),
    /** 이 연결의 동작별 「허용/먼저 묻기」(명세 21 §7). 없는 열쇠는 기본값이다. */
    actions: jsonb('actions').$type<Record<string, 'allow' | 'ask'>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index('connections_user_idx').on(t.userId),
    check('connections_provider_check', sql`${t.provider} IN ('google', 'microsoft', 'naver')`),
    check('connections_status_check', sql`${t.status} IN ('connected', 'reconnect', 'disconnecting')`),
    check('connections_peer_share_check', sql`${t.peerShare} IN ('never', 'by_level')`),
  ],
);

/** 먼저 말한 대상(명세 22 §10). 같은 대상을 다시 말하지 않는다. */
export const suggestionSeen = pgTable(
  'suggestion_seen',
  {
    userId: userRef('user_id'),
    targetHash: text('target_hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('suggestion_seen_key').on(t.userId, t.targetHash)],
);

export const syncJobs = pgTable(
  'sync_jobs',
  {
    id: id(),
    connectionId: uuid('connection_id').notNull().references(() => connections.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    status: text('status').$type<'queued' | 'reading' | 'stopped' | 'done' | 'cancelled'>().notNull().default('queued'),
    pendingIds: jsonb('pending_ids'),
    total: integer('total').notNull().default(0),
    done: integer('done').notNull().default(0),
    failures: integer('failures').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('sync_jobs_connection_idx').on(t.connectionId), check('sync_jobs_status_check', sql`${t.status} IN ('queued', 'reading', 'stopped', 'done', 'cancelled')`)],
);

export const memories = pgTable(
  'memories',
  {
    id: id(),
    userId: userRef('user_id'),
    kind: text('kind').notNull(),
    text: text('text').notNull(),
    textHash: text('text_hash').notNull(),
    source: text('source').notNull(),
    /** 연결을 끊으면 비운다. */
    connectionId: uuid('connection_id').references(() => connections.id, { onDelete: 'set null' }),
    observedAt: ts('observed_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at'),
    confirmedAt: ts('confirmed_at'),
    /** 이 글이 들어온 바깥 글 번호. 글이 바뀌면 새 행이라 새 번호다. */
    outsideAt: bigint('outside_at', { mode: 'number' }).default(sql`next_outside()`),
    /** 지우면 `text` 를 비운다. */
    deletedAt: ts('deleted_at'),
    /** `facts` 와 같은 분류(명세 18 §8). 비면 분류를 매기기 전의 줄이다. */
    category: text('category'),
  },
  (t) => [index('memories_user_idx').on(t.userId)],
);

/** 「함께한 추억」(명세 21 §16.20). 지우면 글을 비우고 [endSeq] 는 남겨 같은 대화로 다시 쓰지 않는다. */
export const diaries = pgTable(
  'diaries',
  {
    id: id(),
    userId: userRef('user_id'),
    title: text('title').notNull(),
    body: text('body').notNull(),
    fromDate: text('from_date').notNull(),
    toDate: text('to_date').notNull(),
    /** 이 일기까지 쓴 마지막 말의 번호. */
    endSeq: bigint('end_seq', { mode: 'number' }).notNull(),
    /** 바깥 글이 섞인 대화에서 쓴 일기(명세 08 §10). 기억으로 실을 때 함께 옮긴다. */
    tainted: boolean('tainted').notNull().default(false),
    outsideAt: bigint('outside_at', { mode: 'number' }),
    createdAt: createdAt(),
    deletedAt: ts('deleted_at'),
    /** 사용자가 직접 고친 때. 되돌리기가 이 일기는 지우지 않는다. */
    editedAt: ts('edited_at'),
  },
  (t) => [index('diaries_user_idx').on(t.userId)],
);

/** 한 기억을 본 연결 전부(명세 18 §8). */
export const memorySources = pgTable(
  'memory_sources',
  {
    memoryId: uuid('memory_id').notNull().references(() => memories.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id').notNull().references(() => connections.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.memoryId, t.connectionId] }), index('memory_sources_connection_idx').on(t.connectionId)],
);

/** 사용자 한 명과 MCP 서버 목록의 서버 하나(명세 18 §9). */
export const mcpConnections = pgTable(
  'mcp_connections',
  {
    id: id(),
    userId: userRef('user_id'),
    serverId: text('server_id').notNull(),
    keyRecord: jsonb('key_record'),
    bind: text('bind'),
    status: text('status').$type<'connected' | 'reconnect'>().notNull().default('connected'),
    tools: jsonb('tools'),
    /** 피클끼리 대화에서 말해도 되는지(명세 21 §16.10). */
    peerShare: text('peer_share').$type<'never' | 'by_level'>().notNull().default('never'),
    /** 저장한 비밀 정보로 연결했으면 그 항목(명세 23 §5). 연결을 저장할 때마다 새로 쓴다. */
    sourceItemId: uuid('source_item_id').references(() => vaultItems.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('mcp_connections_user_server_key').on(t.userId, t.serverId),
    check('mcp_connections_status_check', sql`${t.status} IN ('connected', 'reconnect')`),
    check('mcp_connections_peer_share_check', sql`${t.peerShare} IN ('never', 'by_level')`),
  ],
);

/**
 * OAuth 로 연결하는 중. 앱이 브라우저를 여는 흐름은 시작한 세션이 `ticket` 을 가져와야 연결이 생기고(명세 18 §9),
 * `task_id` 가 있는 흐름은 그 연결 작업의 worker 만 끝낸다(명세 23 §6).
 */
export const mcpFlows = pgTable(
  'mcp_flows',
  {
    state: text('state').primaryKey(),
    userId: userRef('user_id'),
    sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references((): AnyPgColumn => tasks.id, { onDelete: 'cascade' }),
    serverId: text('server_id').notNull(),
    issuer: text('issuer'),
    codeVerifier: text('code_verifier').notNull(),
    appChallenge: text('app_challenge'),
    code: text('code'),
    ticket: text('ticket').unique(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    index('mcp_flows_user_idx').on(t.userId),
    check('mcp_flows_owner_check', sql`${t.taskId} IS NOT NULL OR (${t.sessionId} IS NOT NULL AND ${t.appChallenge} IS NOT NULL)`),
  ],
);

/** 서버별 동적 등록 값(명세 18 §9). */
export const mcpClients = pgTable('mcp_clients', {
  serverId: text('server_id').primaryKey(),
  registration: jsonb('registration').notNull(),
  createdAt: createdAt(),
});

/** 사용자가 더한 MCP 서버(명세 19 §4). `id` 는 `u-` + 8자. */
export const mcpUserServers = pgTable(
  'mcp_user_servers',
  {
    id: text('id').primaryKey(),
    userId: userRef('user_id'),
    name: text('name').notNull(),
    url: text('url').notNull(),
    auth: text('auth').$type<'none' | 'device' | 'oauth' | 'token'>(),
    /** 더 읽지 않는다(`askReads` 가 대신한다). */
    allowed: jsonb('allowed').$type<Record<string, string>>().notNull().default({}),
    /** 「읽기는 묻지 않기」를 껐는가(명세 19 §4). */
    askReads: boolean('ask_reads').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [unique('mcp_user_servers_user_url_key').on(t.userId, t.url), check('mcp_user_servers_auth_check', sql`${t.auth} IN ('none', 'device', 'oauth', 'token')`)],
);

/** 기기 승인을 기다리는 중(명세 19 §4). */
export const mcpDeviceFlows = pgTable(
  'mcp_device_flows',
  {
    id: id(),
    userId: userRef('user_id'),
    serverId: text('server_id').notNull(),
    actionId: uuid('action_id').references((): AnyPgColumn => pendingActions.id, { onDelete: 'cascade' }),
    deviceCode: text('device_code').notNull(),
    userCode: text('user_code').notNull(),
    verificationUri: text('verification_uri').notNull(),
    intervalSeconds: integer('interval_seconds').notNull(),
    /** 다시 물은 횟수. 작업 id 가 흐름 id + 회차다. */
    round: integer('round').notNull().default(0),
    oauth: jsonb('oauth').notNull(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [index('mcp_device_flows_user_idx').on(t.userId)],
);

export const pendingActions = pgTable(
  'pending_actions',
  {
    id: id(),
    userId: userRef('user_id'),
    kind: text('kind').$type<'connect' | 'calendar_add' | 'calendar_change' | 'calendar_delete' | 'mail_change' | 'mail_send' | 'phone_call' | 'automation_offer' | 'mcp_add' | 'profile_intro' | 'suggestion'>().notNull(),
    payload: jsonb('payload').notNull(),
    state: text('state').$type<'open' | 'approved' | 'done' | 'failed' | 'dismissed' | 'expired'>().notNull().default('open'),
    version: integer('version').notNull().default(0),
    taskId: uuid('task_id').references((): AnyPgColumn => tasks.id, { onDelete: 'set null' }),
    expiresAt: ts('expires_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('pending_actions_user_idx').on(t.userId, t.state),
    check('pending_actions_kind_check', sql`${t.kind} IN ('connect', 'calendar_add', 'calendar_change', 'calendar_delete', 'mail_change', 'mail_send', 'phone_call', 'automation_offer', 'mcp_add', 'profile_intro', 'suggestion')`),
    check('pending_actions_state_check', sql`${t.state} IN ('open', 'approved', 'done', 'failed', 'dismissed', 'expired')`),
  ],
);

export const schedules = pgTable(
  'schedules',
  {
    id: id(),
    userId: userRef('user_id'),
    kind: text('kind').$type<'task' | 'briefing' | 'check_reply' | 'reminder'>().notNull(),
    madeBy: text('made_by').$type<'user' | 'pickle'>().notNull(),
    title: text('title').notNull(),
    instruction: text('instruction').notNull().default(''),
    rule: jsonb('rule').notNull(),
    anchorDay: integer('anchor_day'),
    nextAt: ts('next_at'),
    state: text('state').$type<'on' | 'paused' | 'ended'>().notNull().default('on'),
    /** 사용자가 멈춘 것이 아닐 때의 까닭(명세 09 §5). `state='paused'` 일 때만 뜻이 있다. */
    pausedReason: text('paused_reason').$type<'reset' | 'proactive'>(),
    version: integer('version').notNull().default(0),
    target: jsonb('target'),
    expiresAt: ts('expires_at'),
    failures: integer('failures').notNull().default(0),
    /** 만든 쪽의 표시(명세 08 §10). 이 예약이 만든 작업이 물려받는다. */
    tainted: boolean('tainted').notNull().default(false),
    outsideAt: bigint('outside_at', { mode: 'number' }),
    deletedAt: ts('deleted_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('schedules_user_idx').on(t.userId),
    index('schedules_due_idx').on(t.nextAt).where(sql`${t.state} = 'on' AND ${t.deletedAt} IS NULL`),
    uniqueIndex('schedules_one_briefing_key').on(t.userId).where(sql`${t.kind} = 'briefing' AND ${t.deletedAt} IS NULL`),
    check('schedules_kind_check', sql`${t.kind} IN ('task', 'briefing', 'check_reply', 'reminder')`),
    check('schedules_made_by_check', sql`${t.madeBy} IN ('user', 'pickle')`),
    check('schedules_state_check', sql`${t.state} IN ('on', 'paused', 'ended')`),
  ],
);

export const scheduleRuns = pgTable(
  'schedule_runs',
  {
    id: id(),
    /** 예약의 실행. 자동화의 실행(명세 11 §5)은 비어 있고 `automationId` 가 있다. */
    scheduleId: uuid('schedule_id').references(() => schedules.id, { onDelete: 'cascade' }),
    automationId: uuid('automation_id').references((): AnyPgColumn => automations.id, { onDelete: 'cascade' }),
    /** 회차. 한 회차는 한 번만 돈다. */
    slot: ts('slot').notNull(),
    status: text('status').$type<'queued' | 'running' | 'delivering' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'missed' | 'cancelled' | 'expired'>().notNull().default('queued'),
    taskId: uuid('task_id').references((): AnyPgColumn => tasks.id, { onDelete: 'set null' }),
    summary: text('summary'),
    /** 하루 사용량 소진 때문에 건너뛴 실행(`skipped`). */
    limited: boolean('limited').notNull().default(false),
    deliverAt: ts('deliver_at'),
    heartbeatAt: ts('heartbeat_at'),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    unique('schedule_runs_slot_key').on(t.scheduleId, t.slot),
    index('schedule_runs_automation_idx').on(t.automationId).where(sql`${t.automationId} IS NOT NULL`),
    check('schedule_runs_owner_check', sql`(${t.scheduleId} IS NULL) <> (${t.automationId} IS NULL)`),
    check('schedule_runs_status_check', sql`${t.status} IN ('queued', 'running', 'delivering', 'waiting', 'succeeded', 'failed', 'skipped', 'missed', 'cancelled', 'expired')`),
  ],
);

/** 자동화(명세 11): 시작 신호와 할 일 한 벌. */
export const automations = pgTable(
  'automations',
  {
    id: id(),
    userId: userRef('user_id'),
    title: text('title').notNull(),
    /** 사용자 말에서만 만든 할 일 글(§4). */
    instruction: text('instruction').notNull(),
    /** `@pickle/protocol` 의 `AutomationTrigger`. */
    trigger: jsonb('trigger').notNull(),
    action: text('action').$type<'notify' | 'event_card' | 'task'>().notNull(),
    /** `@pickle/protocol` 의 `AutomationOptions`. */
    options: jsonb('options').notNull(),
    state: text('state').$type<'on' | 'paused' | 'ended'>().notNull().default('on'),
    pausedReason: text('paused_reason').$type<'user' | 'login' | 'code' | 'human' | 'blocked' | 'robots' | 'gone' | 'unreadable' | 'computer_limit' | 'failures' | 'disconnected' | 'reset'>(),
    waiting: text('waiting').$type<'access' | 'reauth' | 'reading_off'>(),
    version: integer('version').notNull().default(0),
    /** 첫 확인이 성공한 때. 비어 있으면 「확인중」이다. */
    baselineAt: ts('baseline_at'),
    nextCheckAt: ts('next_check_at'),
    leaseUntil: ts('lease_until'),
    /** 지켜보기가 페이지를 보는 방법. */
    method: text('method').$type<'fetch' | 'computer'>(),
    /** 확인 쪽이 정하는 앞 값·해시·실패 수. */
    watchState: jsonb('watch_state'),
    /** 잇따른 작업 실행 실패. */
    failures: integer('failures').notNull().default(0),
    tainted: boolean('tainted').notNull().default(false),
    outsideAt: bigint('outside_at', { mode: 'number' }),
    /** 다시 로그인 카드의 작업. */
    loginTaskId: uuid('login_task_id').references((): AnyPgColumn => tasks.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    index('automations_user_idx').on(t.userId),
    index('automations_due_idx').on(t.nextCheckAt).where(sql`${t.state} = 'on' AND ${t.deletedAt} IS NULL`),
    check('automations_action_check', sql`${t.action} IN ('notify', 'event_card', 'task')`),
    check('automations_state_check', sql`${t.state} IN ('on', 'paused', 'ended')`),
  ],
);

/** 신호 하나(명세 11 §2). 같은 신호는 `(automation_id, dedupe_key)` 로 한 번만 남는다. */
export const automationEvents = pgTable(
  'automation_events',
  {
    id: id(),
    automationId: uuid('automation_id').notNull().references(() => automations.id, { onDelete: 'cascade' }),
    dedupeKey: text('dedupe_key').notNull(),
    /** 같은 메일 대화처럼 하루 한 번으로 묶는 키. */
    threadKey: text('thread_key'),
    status: text('status').$type<'new' | 'delivered' | 'held' | 'skipped'>().notNull().default('new'),
    /** 말풍선에 낼 가린 글. */
    summary: text('summary'),
    /** 일정 신호의 일정 시각. */
    eventAt: ts('event_at'),
    runId: uuid('run_id').unique().references((): AnyPgColumn => scheduleRuns.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('automation_events_dedupe_key').on(t.automationId, t.dedupeKey),
    index('automation_events_new_idx').on(t.createdAt).where(sql`${t.status} = 'new'`),
    check('automation_events_status_check', sql`${t.status} IN ('new', 'delivered', 'held', 'skipped')`),
  ],
);

/** 조용한 시간에 미룬 폰 알림(명세 11 §11). */
export const heldNotices = pgTable(
  'held_notices',
  {
    id: id(),
    userId: userRef('user_id'),
    kind: text('kind').$type<'event' | 'run' | 'request' | 'suggestion' | 'proactive'>().notNull(),
    refId: uuid('ref_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('held_notices_ref_key').on(t.kind, t.refId), index('held_notices_user_idx').on(t.userId), check('held_notices_kind_check', sql`${t.kind} IN ('event', 'run', 'request', 'suggestion', 'proactive')`)],
);

/** 하루 한도 셈(명세 11 §6). `automationId` 가 비면 사람 전체의 셈이다. */
export const automationUsage = pgTable(
  'automation_usage',
  {
    userId: userRef('user_id'),
    automationId: uuid('automation_id').references(() => automations.id, { onDelete: 'cascade' }),
    /** 사용자 시간대의 날짜. */
    day: date('day').notNull(),
    kind: text('kind').$type<'judge' | 'mail' | 'extract' | 'card' | 'notice' | 'computer' | 'suggest_mail' | 'suggest_judge'>().notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [unique('automation_usage_key').on(t.userId, t.automationId, t.day, t.kind).nullsNotDistinct(), check('automation_usage_kind_check', sql`${t.kind} IN ('judge', 'mail', 'extract', 'card', 'notice', 'computer', 'suggest_mail', 'suggest_judge')`)],
);

/** 자동으로 다시 로그인하지 않을 저장 항목(명세 11 §10). */
export const loginBlocks = pgTable(
  'login_blocks',
  {
    userId: userRef('user_id'),
    itemId: uuid('item_id').notNull().references(() => vaultItems.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemId] })],
);

export const exploreCards = pgTable(
  'explore_cards',
  {
    id: id(),
    userId: userRef('user_id'),
    group: text('group').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    message: text('message').notNull(),
    createdOn: date('created_on').notNull(),
    dismissedAt: ts('dismissed_at'),
    textKey: text('text_key').notNull(),
    /** 분류 탭(명세 21 §16.19). */
    category: text('category'),
    likedAt: ts('liked_at'),
  },
  (t) => [index('explore_cards_user_idx').on(t.userId, t.createdOn)],
);

export const calls = pgTable(
  'calls',
  {
    id: id(),
    /** 누구에게 온 것인지 모르는 걸어 온 전화만 비어 있다. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'user' | 'phone' | 'inbound'>().notNull(),
    /** 걸거나 받은 로그인 세션. 그 세션이 끊기면 통화도 끊는다(명세 09 §5). 아직 받지 않은 전화는 비어 있다. */
    sessionId: uuid('session_id'),
    status: text('status').$type<'starting' | 'active' | 'ended'>().notNull().default('starting'),
    endReason: text('end_reason'),
    /** 음성 에이전트가 10초마다 갱신한다. */
    heartbeatAt: ts('heartbeat_at'),
    createdAt: createdAt(),
    /** 양쪽이 방에 들어온 때. 채팅에 남는 통화 길이를 여기서부터 센다. */
    activeAt: ts('active_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [
    index('calls_user_idx').on(t.userId, t.createdAt),
    index('calls_open_idx').on(t.status).where(sql`${t.status} <> 'ended'`),
    uniqueIndex('calls_one_open_user_key').on(t.userId).where(sql`${t.kind} = 'user' AND ${t.status} <> 'ended'`),
    check('calls_kind_check', sql`${t.kind} IN ('user', 'phone', 'inbound')`),
    check('calls_user_check', sql`${t.userId} IS NOT NULL OR ${t.kind} = 'inbound'`),
    check('calls_status_check', sql`${t.status} IN ('starting', 'active', 'ended')`),
  ],
);

// `@pickle/protocol` 의 `PhoneOutcome` 과 같다.
type PhoneOutcomeValue = 'done' | 'not_done' | 'needs_owner' | 'cut' | 'refused' | 'identity_required' | 'voicemail' | 'ars_failed' | 'wrong_number' | 'no_speech';

/** 대행 전화(연습·실제). 삭제하면 말·조건·결과·번호를 지우고 `created_at`·`called_at`·`dialed_at`·`number_hash` 만 뜻이 남는다(`deleted_at`). */
export const phoneCalls = pgTable(
  'phone_calls',
  {
    id: id(),
    userId: userRef('user_id'),
    callId: uuid('call_id').references(() => calls.id, { onDelete: 'set null' }),
    fromCallId: uuid('from_call_id').references(() => calls.id, { onDelete: 'set null' }),
    practice: boolean('practice').notNull().default(true),
    /** 상대 연락처(`contacts.id`). 연락처를 지워도 기록은 남는다. */
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    label: text('label').notNull(),
    purpose: text('purpose').notNull(),
    terms: jsonb('terms').$type<{ date?: string; time?: string; people?: number; name?: string; items?: string; dates?: string[]; timeTo?: string; timeFrom?: string; times?: string[]; anyTime?: boolean; shown?: string; wake?: boolean; slots?: Array<{ date: string; time?: string; timeTo?: string; timeFrom?: string; times?: string[]; anyTime?: boolean }> }>().notNull().default({}),
    /** 아래 `kind`~`number_hash` 는 실제 전화(`practice = false`)에만 값이 있다(명세 14 §14). */
    kind: text('kind').$type<'book' | 'change' | 'cancel' | 'ask' | 'tell'>(),
    /** `change`·`cancel` 의 지금 예약. 확정 허용 범위가 아니다. */
    existing: jsonb('existing').$type<{ date?: string; time?: string; name?: string }>(),
    /** 숫자만. */
    number: text('number'),
    numberSource: text('number_source').$type<'user' | 'web' | 'phonebook'>(),
    /** 번호 연락처로 건 전화(명세 15 §6.3). */
    phonebookEntryId: uuid('phonebook_entry_id').references((): AnyPgColumn => phonebookEntries.id, { onDelete: 'set null' }),
    sourceUrl: text('source_url'),
    sourceTitle: text('source_title'),
    shareNumber: boolean('share_number').notNull().default(false),
    numberHash: text('number_hash'),
    /** 내 번호를 남겨 달라는 부탁이 있었다. 말하는 것은 `share_number` 가 켜졌을 때만이다. */
    leaveNumber: boolean('leave_number').notNull().default(false),
    scheduledAt: ts('scheduled_at'),
    /** 밤 카드에서 사용자가 「지금 걸기」를 눌렀다. 이 줄의 전화는 밤에도 건다. */
    nightOk: boolean('night_ok').notNull().default(false),
    /** 승인할 때 알려 주기로 한 내 번호의 해시. 걸 때 저장한 번호가 다르면 그 번호는 말하지 않는다. */
    sharedNumberHash: text('shared_number_hash'),
    /** INVITE 직전에 한 번만 쓴다(CAS). 하루·번호별 통수는 이것을 센다. */
    dialedAt: ts('dialed_at'),
    connectedSeconds: integer('connected_seconds'),
    disclose: jsonb('disclose').$type<string[]>().notNull().default([]),
    /** 키패드로 누를 사이트 없는 항목의 식별자·이름과 누른 때. 값은 담지 않는다. */
    secrets: jsonb('secrets').$type<Array<{ id: string; label: string; pressedAt?: string }>>().notNull().default([]),
    status: text('status')
      .$type<'awaiting_approval' | 'scheduled' | 'queued' | 'calling' | 'dialing' | 'active' | 'waiting_owner' | 'completed' | 'no_answer' | 'declined' | 'failed' | 'cancelled'>()
      .notNull(),
    /** `busy` 는 상대가 통화 중이라 거절로 끝난 전화다. */
    outcome: text('outcome').$type<PhoneOutcomeValue | 'busy'>(),
    result: jsonb('result').$type<{ outcome: PhoneOutcomeValue; agreed: 'yes' | 'no' | 'unclear'; date?: string; time?: string; price?: number }>(),
    title: text('title'),
    archivedAt: ts('archived_at'),
    deletedAt: ts('deleted_at'),
    createdAt: createdAt(),
    queuedAt: ts('queued_at'),
    /** 거는 중이 된 때. 하루 횟수는 이것을 센다. */
    calledAt: ts('called_at'),
    answeredAt: ts('answered_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [
    index('phone_calls_user_idx').on(t.userId, t.createdAt),
    index('phone_calls_number_idx').on(t.numberHash, t.dialedAt).where(sql`${t.dialedAt} IS NOT NULL`),
    check('phone_calls_kind_check', sql`${t.kind} IN ('book', 'change', 'cancel', 'ask', 'tell')`),
    check('phone_calls_number_source_check', sql`${t.numberSource} IN ('user', 'web', 'phonebook')`),
    check('phone_calls_status_check', sql`${t.status} IN ('awaiting_approval', 'scheduled', 'queued', 'calling', 'dialing', 'active', 'waiting_owner', 'completed', 'no_answer', 'declined', 'failed', 'cancelled')`),
  ],
);

export const phoneLines = pgTable(
  'phone_lines',
  {
    phoneCallId: uuid('phone_call_id').notNull().references(() => phoneCalls.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    speaker: text('speaker').$type<'pickle' | 'other'>().notNull(),
    text: text('text').notNull(),
    /** 통화 언어가 사용자의 언어와 다를 때 기록 화면에 보일 옮긴 글. */
    shown: text('shown'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.phoneCallId, t.seq] }), check('phone_lines_speaker_check', sql`${t.speaker} IN ('pickle', 'other')`)],
);

export const phoneQuestions = pgTable(
  'phone_questions',
  {
    id: id(),
    phoneCallId: uuid('phone_call_id').notNull().references(() => phoneCalls.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    answer: text('answer'),
    status: text('status').$type<'open' | 'answered' | 'expired'>().notNull().default('open'),
    createdAt: createdAt(),
    answeredAt: ts('answered_at'),
  },
  (t) => [index('phone_questions_call_idx').on(t.phoneCallId), check('phone_questions_status_check', sql`${t.status} IN ('open', 'answered', 'expired')`)],
);

/** 회선 사용 분(명세 14 §10.1·§14). 월 한도의 근거다. 사용자·번호를 담지 않아 계정 삭제 뒤에도 남는다. */
export const phoneUsage = pgTable(
  'phone_usage',
  {
    id: id(),
    /** `calls.id`. voice 작업을 찾는 키. 통화 행이 지워져도 남게 외래 키를 두지 않는다. */
    callId: uuid('call_id').notNull().unique(),
    phoneCallId: uuid('phone_call_id').references(() => phoneCalls.id, { onDelete: 'set null' }),
    /** 상대 번호의 해시. 전화 기록과 계정을 지워도 남아, 걸어 온 번호의 마지막 발신을 앞 사용자로 넘기지 않는다. */
    numberHash: text('number_hash'),
    direction: text('direction').$type<'outbound' | 'inbound'>().notNull(),
    periodStart: ts('period_start').notNull(),
    /** 발신만. INVITE CAS 가 `phone_calls` 와 함께 적는다. */
    dialedAt: ts('dialed_at'),
    /** 걸어 온 전화만. */
    answeredAt: ts('answered_at'),
    reservedMinutes: integer('reserved_minutes').notNull(),
    billedMinutes: integer('billed_minutes'),
    createdAt: createdAt(),
    settledAt: ts('settled_at'),
  },
  (t) => [
    index('phone_usage_period_idx').on(t.periodStart, t.direction),
    index('phone_usage_unsettled_idx').on(t.createdAt).where(sql`${t.settledAt} IS NULL`),
    check('phone_usage_direction_check', sql`${t.direction} IN ('outbound', 'inbound')`),
  ],
);

/** 다시 걸지 않는 번호의 HMAC. 모든 사용자에게 적용하고 만료가 없다. `evidence` 는 90일 뒤 비운다. */
export const phoneBlocks = pgTable('phone_blocks', {
  numberHash: text('number_hash').primaryKey(),
  evidence: text('evidence'),
  createdAt: createdAt(),
});

export const phoneInbound = pgTable(
  'phone_inbound',
  {
    id: id(),
    /** 누구에게 온 것인지 모르면 비어 있다. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    sipCallId: text('sip_call_id').notNull().unique(),
    /** 대응한 발신. */
    phoneCallId: uuid('phone_call_id').references(() => phoneCalls.id, { onDelete: 'set null' }),
    /** 번호를 숨겼으면 null. */
    number: text('number'),
    startedAt: ts('started_at').notNull(),
    endedAt: ts('ended_at'),
    /** 받은 LiveKit 방. 통화 id(=`id`)와 달라 따로 둔다. */
    room: text('room'),
    /** 상대가 다시 걸지 말라고 했다. */
    refused: boolean('refused').notNull().default(false),
    /** 주인에게 알림을 보낸 때. */
    noticedAt: ts('noticed_at'),
  },
  (t) => [index('phone_inbound_user_idx').on(t.userId, t.startedAt)],
);

export const phoneInboundLines = pgTable(
  'phone_inbound_lines',
  {
    inboundId: uuid('inbound_id').notNull().references(() => phoneInbound.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    speaker: text('speaker').$type<'pickle' | 'other'>().notNull(),
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.inboundId, t.seq] }), check('phone_inbound_lines_speaker_check', sql`${t.speaker} IN ('pickle', 'other')`)],
);

/** 사용자의 「내 전화번호」. 보관함과 같은 방식으로 암호화해 `record` 에 둔다. */
export const userPhone = pgTable('user_phone', {
  userId: userRef('user_id').primaryKey(),
  keyId: text('key_id').notNull(),
  record: jsonb('record').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** 사용자의 윈도우 PC(명세 08 §5·§14). 끊으면 `revokedAt` 만 남긴다: 다음 접속에 끊겼다고 알리려고. */
export const pcs = pgTable(
  'pcs',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    pcPublicKey: text('pc_public_key').notNull(),
    phonePublicKey: text('phone_public_key').notNull(),
    /** 폰이 서명한 상한(`SignedCap`). 서버는 전하기만 한다. */
    cap: jsonb('cap').notNull(),
    version: text('version').notNull(),
    /** PC 프로그램이 화면을 다룰 수 있다고 알렸다(명세 10 §12). */
    screen: boolean('screen').notNull().default(false),
    /** PC 가 아직 답하지 않은 「다루는 프로그램」 끄기(`appId` → 앱이 만든 난수). */
    pendingRevokes: jsonb('pending_revokes').$type<Record<string, string>>().notNull().default({}),
    lastSeenAt: ts('last_seen_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('pcs_user_name_key').on(t.userId, t.name).where(sql`revoked_at IS NULL`), index('pcs_user_idx').on(t.userId)],
);

/** 등록 대기. `id` 가 앞으로의 PC id 다. 코드 자체는 서버에 오지 않는다. */
export const pcPairings = pgTable('pc_pairings', {
  id: id(),
  codeHash: text('code_hash').notNull().unique(),
  pcPublicKey: text('pc_public_key').notNull(),
  pcMac: text('pc_mac').notNull(),
  version: text('version').notNull(),
  /** 앱이 승인하면 PC 가 가져갈 것. */
  approval: jsonb('approval'),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
});

/** 명령 기록(명세 08 §14). 원문은 가린 것만 남기고 30일 뒤 지운다. */
export const pcCommands = pgTable(
  'pc_commands',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    pcId: uuid('pc_id').notNull().references(() => pcs.id, { onDelete: 'cascade' }),
    taskId: uuid('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    seq: integer('seq').notNull(),
    tool: text('tool').notNull(),
    detail: text('detail').notNull(),
    /** 화면 도구가 다룬 프로그램 이름. 창 제목·화면 글은 남기지 않는다. */
    program: text('program'),
    outcome: text('outcome').notNull(),
    exitCode: integer('exit_code'),
    createdAt: createdAt(),
  },
  (t) => [
    check('pc_commands_outcome_check', sql`${t.outcome} IN ('ran', 'approved', 'rejected', 'blocked', 'failed', 'stopped', 'unknown')`),
    index('pc_commands_pc_idx').on(t.pcId, t.createdAt),
  ],
);

/** 자체 로그인의 비밀번호(명세 09 §5). 주소는 `auth_identities`(provider='password')에 있다. */
export const passwordCredentials = pgTable('password_credentials', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** 메일 확인 코드의 흐름 하나. 코드는 서버 비밀값의 HMAC 으로만 둔다. 만료분은 새로 만들 때 지운다. */
export const authCodes = pgTable(
  'auth_codes',
  {
    flowId: uuid('flow_id').primaryKey().defaultRandom(),
    purpose: text('purpose').$type<'signup' | 'add' | 'device' | 'reset' | 'admin'>().notNull(),
    email: text('email').notNull(),
    deviceId: uuid('device_id').notNull(),
    codeHmac: text('code_hmac').notNull(),
    inviteId: uuid('invite_id').references(() => invites.id),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
  },
  (t) => [index('auth_codes_email_idx').on(t.email, t.purpose), index('auth_codes_user_idx').on(t.userId)],
);

export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    /** null 이면 만료가 없다. 서버 주인이 낸 코드만 만료가 있다. */
    expiresAt: ts('expires_at'),
    usedAt: ts('used_at'),
  },
  (t) => [index('recovery_codes_user_idx').on(t.userId)],
);

export const trustedDevices = pgTable(
  'trusted_devices',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    lastUsedAt: ts('last_used_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.deviceId] })],
);

/** 번호 연락처(명세 15 §6). 이름·번호·별명은 암호문이다. */
export const phonebookEntries = pgTable(
  'phonebook_entries',
  {
    id: id(),
    userId: userRef('user_id'),
    /** 올린 기기. 직접 추가한 사람은 비어 있다. 기기 행이 지워져도 항목은 남아야 해 참조를 걸지 않는다. */
    deviceId: uuid('device_id'),
    /** 휴대폰의 연락처 식별자. */
    externalId: text('external_id'),
    name: text('name').notNull(),
    numbers: text('numbers').notNull(),
    alias: text('alias'),
    /** 마지막으로 이 항목을 올린 동기화. */
    syncId: uuid('sync_id'),
    /** `phonebook_numbers` 를 채운 때. 비면 worker 가 채운다(명세 17 §8). 번호를 고치면 다시 비운다. */
    hashedAt: ts('hashed_at'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('phonebook_entries_user_idx').on(t.userId),
    uniqueIndex('phonebook_entries_external_key').on(t.userId, t.deviceId, t.externalId).where(sql`${t.externalId} IS NOT NULL`),
  ],
);

export const phonebookSyncs = pgTable(
  'phonebook_syncs',
  {
    id: id(),
    userId: userRef('user_id'),
    deviceId: uuid('device_id').notNull(),
    total: integer('total').notNull(),
    /** 「일부만 허용」. 끝나도 지우지 않는다. */
    partial: boolean('partial').notNull().default(false),
    createdAt: createdAt(),
    endedAt: ts('ended_at'),
  },
  (t) => [index('phonebook_syncs_user_idx').on(t.userId, t.deviceId)],
);

/** 앱에서 지운 연락처. 다시 불러와도 되살리지 않게 이름·번호의 HMAC 만 남긴다. */
export const phonebookDeleted = pgTable(
  'phonebook_deleted',
  {
    userId: userRef('user_id'),
    hash: text('hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.hash] })],
);

/** 휴대폰 캘린더를 켠 기기(명세 15 §7). */
export const calendarDevices = pgTable(
  'calendar_devices',
  {
    deviceId: uuid('device_id').primaryKey().references(() => devices.id, { onDelete: 'cascade' }),
    userId: userRef('user_id'),
    /** 마지막으로 말을 보낸 때. 가장 최근 기기에 먼저 시킨다. */
    lastMessageAt: ts('last_message_at'),
    createdAt: createdAt(),
  },
  (t) => [index('calendar_devices_user_idx').on(t.userId)],
);

/** 서버가 기기에 시킨 일. 읽은 일정은 담지 않는다. */
export const deviceRequests = pgTable(
  'device_requests',
  {
    id: id(),
    userId: userRef('user_id'),
    deviceId: uuid('device_id').notNull().references(() => devices.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    state: text('state').$type<'open' | 'done' | 'failed' | 'expired'>().notNull().default('open'),
    expiresAt: ts('expires_at').notNull(),
    answeredAt: ts('answered_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('device_requests_user_idx').on(t.userId, t.state),
    check('device_requests_state_check', sql`${t.state} IN ('open', 'done', 'failed', 'expired')`),
  ],
);

/** 올리는 중인 첨부가 잡은 총량(명세 15 §3.3). 끝나면 `artifacts` 행이 되고 지운다. */
export const uploadReservations = pgTable(
  'upload_reservations',
  {
    id: id(),
    userId: userRef('user_id'),
    clientId: text('client_id').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    objectKey: text('object_key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('upload_reservations_user_client_key').on(t.userId, t.clientId)],
);

/** 연락처를 묶는 그룹(명세 16 §9). 상대는 모른다. */
export const contactGroups = pgTable(
  'contact_groups',
  { id: id(), userId: userRef('user_id'), name: text('name').notNull(), createdAt: createdAt() },
  (t) => [unique('contact_groups_user_name_key').on(t.userId, t.name)],
);

export const contactGroupMembers = pgTable(
  'contact_group_members',
  {
    groupId: uuid('group_id').notNull().references(() => contactGroups.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.contactId] }), index('contact_group_members_contact_idx').on(t.contactId)],
);

/** 문제 신고(명세 16 §10). */
export const reports = pgTable(
  'reports',
  {
    id: id(),
    userId: userRef('user_id'),
    kind: text('kind').$type<'chat' | 'voice' | 'apps' | 'friends' | 'privacy' | 'account' | 'profile' | 'other'>().notNull(),
    body: text('body').notNull(),
    /** 말풍선에서 열고 체크했을 때만 붙는 그 글. */
    messageText: text('message_text'),
    appVersion: text('app_version'),
    os: text('os'),
    model: text('model'),
    createdAt: createdAt(),
    /** 관리자가 처음 「확인함」으로 바꾼 때(명세 24). null 이면 새 신고다. */
    seenAt: ts('seen_at'),
  },
  (t) => [
    index('reports_user_idx').on(t.userId, t.createdAt),
    check('reports_kind_check', sql`${t.kind} IN ('chat', 'voice', 'apps', 'friends', 'privacy', 'account', 'profile', 'other')`),
  ],
);

/** 개선용 표본(명세 21 §16.23). 켠 사람이 직접 친 글만 담고, 끄면 아직 쓰지 않은 것을 지운다. */
export const improvementSamples = pgTable(
  'improvement_samples',
  {
    messageId: uuid('message_id').primaryKey().references(() => messages.id, { onDelete: 'cascade' }),
    userId: userRef('user_id'),
    text: text('text').notNull(),
    usedAt: ts('used_at'),
    createdAt: createdAt(),
  },
  (t) => [index('improvement_samples_user_idx').on(t.userId)],
);

/** 관리자의 내용 열람 기록(명세 21 §16.24, 24). 책임을 남기려 계정을 지워도 1년 남아 `users` 를 참조하지 않는다. */
export const staffAccessLogs = pgTable(
  'staff_access_logs',
  /** `staff` 는 관리자의 계정 id. 그 계정을 지우면 비운다. */
  { id: id(), staff: text('staff'), targetUserId: uuid('target_user_id').notNull(), reason: text('reason').notNull(), createdAt: createdAt() },
  (t) => [index('staff_access_logs_created_idx').on(t.createdAt)],
);

/** 관리자 화면의 로그인(명세 24). 쿠키 값은 SHA-256 만 둔다. 앱 세션과 따로다. */
export const adminSessions = pgTable(
  'admin_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [index('admin_sessions_user_idx').on(t.userId), index('admin_sessions_expires_idx').on(t.expiresAt)],
);

/** 관리자가 한 일(명세 24). 번호·대화 내용·까닭의 글은 적지 않는다. 1년 뒤 worker 가 지운다. */
export const adminActions = pgTable(
  'admin_actions',
  {
    id: id(),
    /** 한 사람의 계정 id. 계정을 지우면 비운다. */
    adminId: uuid('admin_id'),
    action: text('action').notNull(),
    /** 대상의 id. 대상 사용자의 계정을 지우면 비운다. */
    target: text('target'),
    createdAt: createdAt(),
  },
  (t) => [index('admin_actions_created_idx').on(t.createdAt)],
);

/** 관리자가 저장한 한도(명세 24). 행은 하나(`id` 1)이고 `saved` 에 없는 칸은 환경값을 따른다. null 은 「제한 없음」. */
export const serverLimits = pgTable(
  'server_limits',
  {
    id: integer('id').primaryKey(),
    /** 저장할 때마다 오른다. 두 사람이 함께 고치는 것을 알아챈다. */
    revision: integer('revision').notNull().default(0),
    saved: jsonb('saved').$type<Record<string, number | null>>().notNull().default({}),
  },
  (t) => [check('server_limits_single_check', sql`${t.id} = 1`)],
);

/** 업체의 파트너 등록 신청(명세 21 §16.11). 직원이 승인한 것만 목록에 오른다. */
export const partnerApplications = pgTable(
  'partner_applications',
  {
    id: id(),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    method: text('method').$type<'browser' | 'mcp'>().notNull(),
    url: text('url').notNull(),
    description: text('description').notNull(),
    contact: text('contact').notNull(),
    status: text('status').$type<'pending' | 'approved' | 'rejected'>().notNull().default('pending'),
    decidedBy: text('decided_by'),
    decidedAt: ts('decided_at'),
    createdAt: createdAt(),
  },
  (t) => [index('partner_applications_status_idx').on(t.status, t.createdAt)],
);

/** 파트너 서비스에 넣은 주문(명세 21 §16.11). 승인 한 번(`requestId`)에 하나다. */
export const partnerOrders = pgTable(
  'partner_orders',
  {
    id: id(),
    userId: userRef('user_id'),
    requestId: text('request_id').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    price: integer('price'),
    /** `unknown` 은 넣었는지 확인하지 못한 주문이다(「확인 필요」). */
    status: text('status').$type<'placing' | 'awaiting_payment' | 'ordered' | 'done' | 'failed' | 'unknown'>().notNull(),
    orderId: text('order_id'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('partner_orders_request_idx').on(t.requestId), index('partner_orders_user_idx').on(t.userId, t.createdAt)],
);

/** 삭제 장부(명세 16 §7). 사용자 행이 지워진 뒤에도 남아야 해 `users` 를 참조하지 않는다. */
export const accountDeletions = pgTable('account_deletions', {
  userId: uuid('user_id').primaryKey(),
  /** 갱신 토큰을 든 기기에 `account_deleted` 를 내려고 적어 둔다. */
  sessionIds: jsonb('session_ids').$type<string[]>().notNull(),
  requestedAt: ts('requested_at').notNull(),
  doneAt: ts('done_at'),
});

// --- 번호 인증과 맞추기(명세 17 §8). 키는 `PHONEBOOK_KEY` 에서 끌어낸다 ---

/** 문자 코드로 확인한 내 번호. 한 번호는 한 계정에만 있다. */
export const verifiedPhones = pgTable('verified_phones', {
  userId: userRef('user_id').primaryKey(),
  numberHash: text('number_hash').notNull().unique(),
  /** 봉인한 번호. */
  record: text('record').notNull(),
  discoverable: boolean('discoverable').notNull().default(true),
  verifiedAt: ts('verified_at').notNull().defaultNow(),
});

/** 가입 대기 신청(명세 21 §16.28). 번호 인증을 거친 것만 받고 계정이 생기거나 신청을 거두면 지운다. */
export const signupWaitlist = pgTable('signup_waitlist', {
  numberHash: text('number_hash').primaryKey(),
  /** 봉인한 번호. 들어올 수 있게 됐다고 알릴 때만 연다. */
  record: text('record').notNull(),
  locale: screenLocale('locale').notNull(),
  createdAt: createdAt(),
  /** 초대를 보낸 때. */
  invitedAt: ts('invited_at'),
  /** 보낸 초대. 어느 가입 길로든 이 초대를 쓰면 신청을 지운다. */
  inviteId: uuid('invite_id').references(() => invites.id, { onDelete: 'set null' }),
  /** 보내지 못한 때. 못 보낸 번호가 뒤의 대기자를 막지 않게 뒤로 미룬다. */
  failedAt: ts('failed_at'),
});

export const phoneCodes = pgTable(
  'phone_codes',
  {
    id: id(),
    userId: userRef('user_id'),
    numberHash: text('number_hash').notNull(),
    record: text('record').notNull(),
    codeHmac: text('code_hmac').notNull(),
    /** 코드를 받을 때 고른 「번호로 나를 찾게 하기」. */
    discoverable: boolean('discoverable').notNull().default(true),
    attempts: integer('attempts').notNull().default(0),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
  },
  (t) => [index('phone_codes_user_idx').on(t.userId, t.numberHash)],
);

/**
 * 보낸 문자의 셈. 30일 뒤 지운다. 계정을 지우면 `userId` 만 비운다.
 * `outcome`: `sent` 보냄, `unconfirmed` 보냈는지 모름, `refused` 업체가 거절(서버 상한에만 센다), `verified` 인증까지 끝남, `reset` 운영 명령이 비움(서버 상한에만 센다).
 */
export const smsSends = pgTable(
  'sms_sends',
  {
    id: id(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    numberHash: text('number_hash').notNull(),
    ipHash: text('ip_hash').notNull(),
    outcome: text('outcome').$type<'sent' | 'unconfirmed' | 'refused' | 'verified' | 'reset'>().notNull(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [
    check('sms_sends_outcome_check', sql`${t.outcome} IN ('sent', 'unconfirmed', 'refused', 'verified', 'reset')`),
    index('sms_sends_number_idx').on(t.numberHash, t.at),
    index('sms_sends_user_idx').on(t.userId, t.at),
    index('sms_sends_ip_idx').on(t.ipHash, t.at),
    index('sms_sends_at_idx').on(t.at),
  ],
);

/** 주소록 항목의 010 번호 해시. */
export const phonebookNumbers = pgTable(
  'phonebook_numbers',
  {
    entryId: uuid('entry_id').notNull().references(() => phonebookEntries.id, { onDelete: 'cascade' }),
    userId: userRef('user_id'),
    hash: text('hash').notNull(),
  },
  (t) => [primaryKey({ columns: [t.entryId, t.hash] }), index('phonebook_numbers_hash_idx').on(t.hash), index('phonebook_numbers_user_idx').on(t.userId)],
);

/** 주소록 항목과 피클 계정의 연결. `ask` 는 사용자에게 확인받는 중이다. */
export const phonebookLinks = pgTable(
  'phonebook_links',
  {
    id: id(),
    entryId: uuid('entry_id').notNull().references(() => phonebookEntries.id, { onDelete: 'cascade' }),
    peerUserId: userRef('peer_user_id'),
    numberHash: text('number_hash').notNull(),
    state: text('state').$type<'linked' | 'ask'>().notNull(),
  },
  (t) => [
    unique('phonebook_links_entry_peer_key').on(t.entryId, t.peerUserId),
    check('phonebook_links_state_check', sql`${t.state} IN ('linked', 'ask')`),
    index('phonebook_links_peer_idx').on(t.peerUserId),
  ],
);

/** 다시 잇지 않는 상대: 지웠거나 「이 사람이 아니에요」·「아니요」라고 한 사람. */
export const phonebookUnlinked = pgTable(
  'phonebook_unlinked',
  { userId: userRef('user_id'), peerUserId: userRef('peer_user_id'), createdAt: createdAt() },
  (t) => [primaryKey({ columns: [t.userId, t.peerUserId] })],
);

/** 맞춰 본 번호 해시. 30일에 새 해시의 상한을 센다(§5). */
export const phonebookProbes = pgTable(
  'phonebook_probes',
  { userId: userRef('user_id'), hash: text('hash').notNull(), at: ts('at').notNull().defaultNow() },
  (t) => [primaryKey({ columns: [t.userId, t.hash] }), index('phonebook_probes_at_idx').on(t.userId, t.at)],
);

/** 사용자의 하루 사용량 창(명세 21 §3). `resetAt` 이 지난 행은 다음에 셀 때 새 창이 된다. */
export const usageWindows = pgTable('usage_windows', {
  userId: userRef('user_id').primaryKey(),
  used: bigint('used', { mode: 'number' }).notNull().default(0),
  resetAt: ts('reset_at').notNull(),
  /** 티켓으로 전화 통수를 되돌린 때. */
  phoneResetAt: ts('phone_reset_at'),
  /** 「한도 때문에 예약을 건너뜀」을 이 창에서 알린 때. */
  skipNoticedAt: ts('skip_noticed_at'),
});

/** 이미 더한 셈. 같은 `key` 로 다시 오면 더하지 않는다. */
export const usageCharges = pgTable(
  'usage_charges',
  { userId: userRef('user_id').notNull(), key: text('key').notNull(), createdAt: createdAt() },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

export const usageTickets = pgTable(
  'usage_tickets',
  {
    id: id(),
    userId: userRef('user_id').notNull(),
    reason: text('reason').$type<'onboarding' | 'friends' | 'invite' | 'review' | 'event' | 'purchase' | 'admin'>().notNull(),
    /** 같은 이유로 여러 번 받는 것을 가르는 값: 초대·후기·구매의 id, 행사 이름. 한 번뿐인 이유는 빈 글이다. */
    source: text('source').notNull().default(''),
    kind: text('kind').$type<'full' | 'half'>().notNull().default('full'),
    seq: integer('seq').notNull().default(0),
    usedAt: ts('used_at'),
    /** 쓴 요청의 키. 같은 요청이 두 장을 쓰지 않게 한다. */
    useKey: text('use_key'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('usage_tickets_grant_idx').on(t.userId, t.reason, t.source, t.seq), check('usage_tickets_reason_check', sql`${t.reason} IN ('onboarding', 'friends', 'invite', 'review', 'event', 'purchase', 'admin')`), check('usage_tickets_kind_check', sql`${t.kind} IN ('full', 'half')`)],
);

/** 티켓을 받으려고 낸 후기 링크. 운영자가 보고 지급하거나 돌려보낸다. */
export const reviewSubmissions = pgTable(
  'review_submissions',
  {
    id: id(),
    userId: userRef('user_id').notNull(),
    url: text('url').notNull(),
    status: text('status').$type<'pending' | 'granted' | 'rejected'>().notNull().default('pending'),
    decidedAt: ts('decided_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('review_submissions_open_idx').on(t.userId).where(sql`${t.status} <> 'rejected'`), check('review_submissions_status_check', sql`${t.status} IN ('pending', 'granted', 'rejected')`)],
);

/** 앱에서 산 티켓의 주문(단건 결제). */
export const ticketPurchases = pgTable(
  'ticket_purchases',
  {
    id: id(),
    /** 계정을 지우면 비운다. 결제한 기록은 회계·법적 의무로 남긴다. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    kind: text('kind').$type<'full' | 'half'>().notNull(),
    price: integer('price').notNull(),
    status: text('status').$type<'pending' | 'paid' | 'refunded'>().notNull().default('pending'),
    /** 누름마다의 값. 같은 값으로는 주문이 하나다. */
    key: text('key'),
    /** 앱 스토어 결제의 스토어와 그 스토어가 결제를 가리키는 값. 같은 결제는 한 번만 센다. */
    store: text('store').$type<'play' | 'appstore'>(),
    storeRef: text('store_ref'),
    createdAt: createdAt(),
  },
  (t) => [index('ticket_purchases_user_idx').on(t.userId), uniqueIndex('ticket_purchases_key_unique').on(t.userId, t.key), uniqueIndex('ticket_purchases_ref_unique').on(t.store, t.storeRef), check('ticket_purchases_kind_check', sql`${t.kind} IN ('full', 'half')`), check('ticket_purchases_status_check', sql`${t.status} IN ('pending', 'paid', 'refunded')`)],
);

/** 영수증을 확인한 적 없는 구매의 환불 알림. 알림은 믿지 않고, 그 영수증이 오면 스토어에 환불을 묻는다. */
export const ticketRefundNotices = pgTable('ticket_refund_notices', {
  storeRef: text('store_ref').primaryKey(),
  createdAt: createdAt(),
});

/** 주·월·년 한도의 셈. `resetAt` 이 지난 행은 다음에 셀 때 0 에서 다시 센다. */
export const usagePeriods = pgTable(
  'usage_periods',
  {
    userId: userRef('user_id').notNull(),
    period: text('period').$type<'week' | 'month' | 'year'>().notNull(),
    used: bigint('used', { mode: 'number' }).notNull().default(0),
    resetAt: ts('reset_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.period] }), check('usage_periods_period_check', sql`${t.period} IN ('week', 'month', 'year')`)],
);

/** 2단계 인증(명세 21 §16.25). 비밀 키는 봉인해 둔다. */
export const mfaSettings = pgTable('mfa_settings', {
  userId: userRef('user_id').primaryKey(),
  totpSecret: text('totp_secret'),
  /** 마지막으로 쓴 인증 앱 코드의 시간 칸. 같은 코드를 두 번 받지 않는다. */
  totpLastStep: integer('totp_last_step').notNull().default(0),
  smsEnabledAt: ts('sms_enabled_at'),
  defaultMethod: text('default_method').$type<'totp' | 'sms'>(),
});

/** 2단계를 못 할 때 한 번씩 쓰는 코드. 해시만 둔다. */
export const mfaBackupCodes = pgTable(
  'mfa_backup_codes',
  {
    userId: userRef('user_id'),
    codeHash: text('code_hash').notNull(),
    usedAt: ts('used_at'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.codeHash] })],
);

/** 첫 로그인 수단을 통과한 뒤 2단계를 기다리는 로그인. */
export const mfaChallenges = pgTable(
  'mfa_challenges',
  {
    id: id(),
    userId: userRef('user_id'),
    deviceId: uuid('device_id').notNull(),
    model: text('model'),
    appVersion: text('app_version'),
    method: text('method').notNull(),
    /** 관리자 로그인의 진행(명세 24). `device_id` 는 시작한 브라우저의 값이다. 앱의 2단계 길에는 보이지 않는다. */
    admin: boolean('admin').notNull().default(false),
    smsHmac: text('sms_hmac'),
    smsSentAt: ts('sms_sent_at'),
    attempts: integer('attempts').notNull().default(0),
    /** 로그인한 기기에 묻는 중이면 그 답. */
    approval: text('approval').$type<'pending' | 'approved' | 'denied'>(),
    approvalAt: ts('approval_at'),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('mfa_challenges_user_idx').on(t.userId)],
);

export const passkeys = pgTable(
  'passkeys',
  {
    id: id(),
    userId: userRef('user_id'),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull().default(0),
    name: text('name').notNull(),
    createdAt: createdAt(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [index('passkeys_user_idx').on(t.userId)],
);

/** 도구가 돌려준 글에 나온 웹 주소의 해시(명세 21 §16.3). */
export const seenUrls = pgTable(
  'seen_urls',
  { userId: userRef('user_id'), urlHash: text('url_hash').notNull() },
  (t) => [primaryKey({ columns: [t.userId, t.urlHash] })],
);

/** 계정 프로필(명세 21 §16.7). 이름은 `users.name` 이다. */
export const accountProfiles = pgTable('account_profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  /** 프로필 링크에 쓰는 값. 다른 번호와 이어지지 않는 무작위다. */
  publicId: text('public_id').notNull().unique(),
  pronouns: text('pronouns').notNull().default(''),
  bio: text('bio').notNull().default(''),
  lightIntro: text('light_intro').notNull().default(''),
  photoKey: text('photo_key'),
  /** 저장 충돌을 판정한다. */
  version: integer('version').notNull().default(0),
});

export const follows = pgTable(
  'follows',
  { followerId: userRef('follower_id'), followeeId: userRef('followee_id'), createdAt: createdAt() },
  (t) => [primaryKey({ columns: [t.followerId, t.followeeId] }), index('follows_followee_idx').on(t.followeeId)],
);

/** 연결 목록에 없어 연결을 부탁받은 서비스의 이름(명세 21 §16.10). */
export const connectionRequests = pgTable(
  'connection_requests',
  { userId: userRef('user_id'), name: text('name').notNull(), createdAt: createdAt() },
  (t) => [primaryKey({ columns: [t.userId, t.name] }), check('connection_requests_name_check', sql`length(${t.name}) BETWEEN 1 AND 50`)],
);

/** 휴대폰 데이터를 켠 기기(명세 21 §16.31). 읽은 것은 저장하지 않는다. */
export const phoneDataDevices = pgTable(
  'phone_data_devices',
  {
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    userId: userRef('user_id'),
    kind: text('kind').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.deviceId, t.kind] }),
    index('phone_data_devices_user_idx').on(t.userId, t.kind),
    check('phone_data_devices_kind_check', sql`${t.kind} IN ('alarm', 'reminders', 'photos', 'music', 'steps', 'screen_time', 'location', 'location_background')`),
  ],
);

/**
 * 가장 최근의 위치 하나(명세 21 §16.29). 지난 곳은 두지 않는다.
 * 위치 연결을 끄거나 기기가 지워지면 켠 행을 따라 함께 지워진다.
 */
export const userLocations = pgTable(
  'user_locations',
  {
    userId: userRef('user_id').primaryKey(),
    deviceId: uuid('device_id').notNull(),
    kind: text('kind').notNull().default('location'),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    accuracy: doublePrecision('accuracy'),
    at: ts('at').notNull(),
    /** 마지막으로 말을 건 자리. 같은 곳에서 되풀이하지 않는 데만 쓴다. */
    spokenLat: doublePrecision('spoken_lat'),
    spokenLng: doublePrecision('spoken_lng'),
    spokenAt: ts('spoken_at'),
  },
  (t) => [
    foreignKey({ columns: [t.deviceId, t.kind], foreignColumns: [phoneDataDevices.deviceId, phoneDataDevices.kind] }).onDelete('cascade'),
    check('user_locations_kind_check', sql`${t.kind} = 'location'`),
  ],
);

/** 휴대폰 데이터 가운데 남에게 말해도 되게 둔 것. 행이 없으면 말하지 않는다. */
export const phoneShares = pgTable(
  'phone_shares',
  {
    userId: userRef('user_id'),
    kind: text('kind').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.kind] }),
    check('phone_shares_kind_check', sql`${t.kind} IN ('calendar', 'reminders', 'photos', 'music', 'steps', 'screen_time')`),
  ],
);
