import { checkLlmConfig } from '@pickle/agent';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Db } from '@pickle/db';
import { type SmsSender, Subscriber, subscriberConnection, type PeerDeps, type StagingModels } from '@pickle/events';
import { loadCallSettings, loadConnectSettings, type CallSettings, type ReaderModel, type ConnectSettings, type MediaRelay, localeOf, localizeDeep } from '@pickle/protocol';
import type { TextToSpeech } from '@pickle/voice';
import { GatewayTts } from '@pickle/voice';
import { EdgeTextToSpeech } from '@pickle/voice/edge';
import type { NoticeMailJob, Queues } from '@pickle/queues';
import type { ObjectStore } from '@pickle/storage';
import type { LoginStateStore, UseLogReader, SecretVault } from '@pickle/vault';
import type { PaymentWallet } from '@pickle/core/purchase/wallet.js';
import type { AppTicketStore, TicketStore } from '@pickle/core/purchase/ticketStore.js';
import type { RoomService, VoiceGateway } from '@pickle/voice';
import type { Config } from './config.js';
import { createIdpClient, type IdpClient } from './idp.js';
import { registerActionRoutes } from './routes/actions.js';
import { registerCallRoutes } from './routes/calls.js';
import { registerDevCallRoutes } from './routes/devCalls.js';
import { registerDevRealModelRoutes } from './routes/devRealModel.js';
import { registerDevPhoneRoutes } from './routes/devPhone.js';
import { registerPhoneCallRoutes } from './routes/phoneCalls.js';
import { registerPhoneTalkRoutes } from './routes/phoneTalk.js';
import { registerPhoneInboundRoutes } from './routes/phoneInbound.js';
import { registerConnectionRoutes } from './routes/connections.js';
import { registerExploreRoutes } from './routes/explore.js';
import { registerMemoryRoutes } from './routes/memories.js';
import { registerDiaryRoutes } from './routes/diaries.js';
import { registerRuleRoutes } from './routes/rules.js';
import { registerFeatureRoutes } from './routes/features.js';
import { registerConnectionRequestRoutes } from './routes/connectionRequests.js';
import { registerConnectCatalogRoutes } from './routes/connectCatalog.js';
import { loadConnectCatalog, type ConnectCatalog } from './connectCatalog.js';
import { registerUsageRoutes } from './routes/usage.js';
import { registerRewindRoutes } from './routes/rewind.js';
import { registerMcpRoutes } from './routes/mcp.js';
import { registerFinanceRoutes } from './routes/finance.js';
import { financeProvider } from '@pickle/core/connect/finance/index.js';
import type { FinanceProvider } from '@pickle/core/base/financeContract.js';
import { registerVoicePreviewRoutes } from './routes/voicePreview.js';
import { registerScheduleRoutes } from './routes/schedules.js';
import { registerArtifactRoutes } from './routes/artifacts.js';
import { registerAutomationRoutes } from './routes/automations.js';
import { registerContactRoutes } from './routes/contacts.js';
import { registerFactRoutes } from './routes/facts.js';
import { registerPeerRoutes } from './routes/peer.js';
import { registerAppTicketRoutes } from './routes/appTicket.js';
import { CoturnRelay } from './liveRelay.js';
import { sessionReauth, type ReauthVerifier } from './reauth.js';
import { registerIntegrityCheck } from './login/integrity.js';
import { registerLoginRoutes } from './login/adapters.js';
import { SmtpMailSender, type MailSender } from './mail/sender.js';
import { sendKeyTakenMail } from './vaultTransfer.js';
import { MailService } from './mail/service.js';
import { registerLiveRoutes } from './routes/live.js';
import { registerMessageRoutes } from './routes/messages.js';
import { registerOnboardingRoutes } from './routes/onboarding.js';
import { registerPickleRoutes } from './routes/pickle.js';
import { PcHub, type PcTimings } from './pcHub.js';
import { registerPcRoutes } from './routes/pcs.js';
import { registerPcSocket } from './routes/pcSocket.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerInviteRoutes } from './routes/invites.js';
import { registerInviteLinkRoutes } from './routes/inviteLinks.js';
import { registerSessionRoutes } from './routes/session.js';
import { registerSearchRoutes } from './routes/search.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerVerifiedPhoneRoutes } from './routes/verifiedPhone.js';
import { registerVaultRoutes } from './routes/vault.js';
import { registerWalletRoutes } from './routes/wallet.js';
import { registerWsRoutes } from './routes/ws.js';
import { registerAttachmentRoutes } from './routes/attachments.js';
import { registerProfileRoutes } from './routes/profiles.js';
import { registerPartnerRoutes } from './routes/partners.js';
import { registerAdminRoutes } from './admin/routes.js';
import { registerDictationRoutes, type DictationDeps } from './routes/dictation.js';
import { previewFetcher, type PreviewFetch } from './linkPreview.js';
import { registerLinkPreviewRoutes } from './routes/linkPreview.js';
import { registerPhonebookRoutes } from './routes/phonebook.js';
import { registerDeviceRequestRoutes } from './routes/deviceRequests.js';
import { registerDeviceCalendarRoutes } from './routes/deviceCalendar.js';
import { registerPhoneDataRoutes } from './routes/phoneData.js';
import { registerTaskRoutes } from './routes/tasks.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerDeletionRoutes } from './routes/deletion.js';
import { registerSharingRoutes } from './routes/sharing.js';
import { registerGroupRoutes } from './routes/groups.js';
import { registerConversationRoutes } from './routes/conversations.js';
import { registerReportRoutes } from './routes/reports.js';

/** `getJob`·`toKey` 는 통화 청소가 voice 작업이 살아 있는지 볼 때 쓴다. */
export type VoiceQueue = Pick<Queues['voice'], 'add'> & Partial<Pick<Queues['voice'], 'getJob' | 'toKey'>>;

/** 피클 세팅 작업을 큐에 넣는 자리. 실제 큐(BullMQ)는 worker 티켓에서 붙인다. */
export interface SetupQueue {
  enqueue(userId: string): Promise<void>;
}

/** 대화 큐(`chat`)에 일을 넣는 자리. 사용자별로 하나씩 직렬로 돈다. */
export interface ChatQueue {
  /** 사용자가 말을 보냈다 → 대화 차례. */
  enqueueTurn(userId: string, messageId: string): Promise<void>;
  /** 선택 카드에서 고르는 일이 끝났다 → 확인 말풍선. */
  enqueueChoiceConfirm(userId: string, messageId: string, choiceId: string): Promise<void>;
}

/** `computer` 큐에 일을 넣는 자리(허락 답 뒤 재개, MCP 연결 작업). */
export interface ComputerQueue {
  enqueue(taskId: string, userId: string): Promise<void>;
  enqueueResume(taskId: string, userId: string, requestId: string): Promise<void>;
}

/** 비밀 보관 어댑터(셋째 조각 명세 §13). */
export interface VaultAdapters {
  secrets: SecretVault;
  loginStates: LoginStateStore;
  logs: UseLogReader;
}

export interface AppDeps {
  db: Db;
  /** 링크 미리보기가 바깥을 받는 길. 기본은 공인 주소의 https 만 받는다. */
  previewFetch?: PreviewFetch;
  config: Config;
  /** 이벤트 발행·상태 줄용 Redis 연결. 앱이 닫아 주지 않는다. */
  redis: Redis;
  /** 자체 로그인의 메일. 기본은 설정의 SMTP. */
  mailSender?: MailSender;
  /** 시험에서 시각을 당기려고 바꿀 수 있다. */
  now?: () => number;
  setupQueue?: SetupQueue;
  chatQueue?: ChatQueue;
  computerQueue?: ComputerQueue;
  /** 보관함 객체 저장소(MinIO). 없으면 보관함 본문 API 는 503. */
  store?: ObjectStore;
  /** 삭제 장부를 덧쓰는 버킷. 계정 삭제를 켜면 있어야 한다. */
  deletionLedger?: ObjectStore;
  /** 없으면(`VAULT_GATE_URL` 없는 배포) `/v1/vault/*` 는 404. */
  vault?: VaultAdapters;
  /** 외부 간편결제. `WALLET_PROVIDER` 의 구현이다. 없으면 `/v1/wallet` 은 404. */
  wallet?: PaymentWallet;
  /** 티켓 단건 결제의 스토어. 실제 구현이 없어 배포는 넣지 않는다. 없으면 구매가 보이지 않는다. */
  ticketStore?: TicketStore;
  /** 앱 안 구매 창으로 파는 스토어의 서버 확인. */
  appStores?: AppTicketStore[];
  /** 키를 바꾸기 전의 「새로 로그인했는가」. */
  reauth?: ReauthVerifier;
  /** 직접 조작의 중계 자격. 기본은 설정의 coturn. */
  relay?: MediaRelay;
  /** 용건 서비스의 바꿔 끼우는 자리. 비우면 아무것도 하지 않는다. */
  peer?: Partial<Pick<PeerDeps, 'transport' | 'tasks' | 'changed'>>;
  /** 메일·일정 연결 설정. 기본은 env. */
  connect?: ConnectSettings;
  /** 연결 화면의 서비스 목록(명세 25 §2). 기본은 env 의 파일을 한 번 읽는다. */
  connectCatalog?: ConnectCatalog;
  /** 없으면 `FINANCE_PROVIDER` 를 읽는다. */
  finance?: FinanceProvider | null;
  /** 이 사용자의 메일·일정을 볼 읽는 모델이 있다(없으면 연결을 열지 않는다, 명세 06 §7). 기본은 있다. */
  canRead?: (userId: string) => boolean;
  readerModel?: (userId: string) => ReaderModel | undefined;
  /** `connect`·`schedule` 큐 생산자. 없으면 버린다. */
  connectQueue?: Pick<Queues['connect'], 'add'>;
  scheduleQueue?: Pick<Queues['schedule'], 'add'>;
  automationQueue?: Pick<Queues['automations'], 'add'>;
  /** 통화 설정(명세 07). 기본은 env. */
  calls?: CallSettings;
  /** 목소리 미리 듣기의 합성. 기본은 Edge TTS. */
  previewTts?: TextToSpeech;
  /** 방·게이트웨이. 없으면 통화를 만들 수 없다. */
  rooms?: RoomService;
  voiceGateway?: VoiceGateway;
  /** 받아쓰기의 음성 게이트웨이. 없으면 앱은 기기 음성 인식을 쓴다. */
  dictation?: DictationDeps;
  /** `voice`·`phone` 큐 생산자. 없으면 버린다. */
  voiceQueue?: VoiceQueue;
  phoneQueue?: Pick<Queues['phone'], 'add'>;
  phonebookQueue?: Pick<Queues['phonebook'], 'add'>;
  /** `notice` 큐 생산자. 없으면 버린다. */
  noticeQueue?: Pick<Queues['notice'], 'add'>;
  noticeMailQueue?: Pick<Queues['noticeMail'], 'add'>;
  /** 알림 메일 큐의 소비자를 띄운다. 메일 설정이 있을 때만 부른다. */
  noticeMails?: (run: (job: NoticeMailJob) => Promise<void>) => { close(): Promise<void> };
  /** PC 연결의 시간값. 시험에서 당긴다. */
  pcTimings?: Partial<PcTimings>;
  /** 스테이징의 리뷰용 진짜 모델(`openStagingModels`). 운영은 null 이라 경로가 없다. */
  stagingModels?: StagingModels | null;
  /** 실제 전화의 광고·괴롭힘 분류. 없으면 분류하지 못한 것으로 본다. */
  phoneContent?: PhoneContentCheck;
  /** 통화 중 물음에 영어·일본어로 적은 답을 한국어로 옮긴다. 없으면 옮기지 못한 것으로 본다. */
  phoneKorean?: PhoneTranslate;
  /** 시험의 문자 발송기. 없으면 설정의 `SMS_PROVIDER` 를 쓴다. */
  smsSender?: SmsSender;
}

export type PhoneContentCheck = (userId: string, content: Record<string, unknown>) => Promise<boolean>;
export type PhoneTranslate = (userId: string, asked: { question: string; said: string }) => Promise<string>;

export interface AppContext {
  db: Db;
  previewFetch: PreviewFetch;
  config: Config;
  redis: Redis;
  subscriber: Subscriber;
  now: () => number;
  /** 발급자 이름 → 클라이언트. `oidc` 를 끄면 비어 있다. */
  idps: Map<string, IdpClient>;
  /** `password` 를 끄면 null. */
  mail: MailService | null;
  /** 시험의 문자 발송기. 없으면 설정의 업체를 쓴다. */
  smsSender?: SmsSender;
  setupQueue: SetupQueue;
  chatQueue: ChatQueue;
  computerQueue: ComputerQueue;
  store: ObjectStore | null;
  deletionLedger: ObjectStore | null;
  vault: VaultAdapters | null;
  wallet: PaymentWallet | null;
  ticketStore: TicketStore | null;
  appStores: AppTicketStore[];
  reauth: ReauthVerifier;
  relay: MediaRelay | null;
  peer: PeerDeps;
  connect: ConnectSettings;
  connectCatalog: ConnectCatalog;
  /** 금융 계좌 업체. 없으면 null. */
  finance: FinanceProvider | null;
  canRead: (userId: string) => boolean;
  readerModel: (userId: string) => ReaderModel | undefined;
  connectQueue: Pick<Queues['connect'], 'add'>;
  scheduleQueue: Pick<Queues['schedule'], 'add'>;
  automationQueue: Pick<Queues['automations'], 'add'>;
  calls: CallSettings;
  phoneContent: PhoneContentCheck;
  phoneKorean: PhoneTranslate;
  previewTts: TextToSpeech;
  rooms: RoomService | null;
  voiceGateway: VoiceGateway | null;
  dictation: DictationDeps | null;
  voiceQueue: VoiceQueue;
  phoneQueue: Pick<Queues['phone'], 'add'>;
  phonebookQueue: Pick<Queues['phonebook'], 'add'>;
  noticeQueue: Pick<Queues['notice'], 'add'>;
  noticeMailQueue: Pick<Queues['noticeMail'], 'add'>;
  /** `PC_ENABLED=0` 이면 null. */
  pcHub: PcHub | null;
}

const LOCALIZED_ROUTES = /^\/v1\/(explore|automations|schedules|connections|finance|mcp|phone-calls|phone-inbound|tasks|history)\b/;

/** 목소리 목록과 미리 듣기는 통화가 쓰는 합성 어댑터를 따른다. */
const defaultTts = ({ ttsProvider, gateway }: CallSettings): TextToSpeech =>
  ttsProvider === 'mac' && gateway ? new GatewayTts({ ...gateway, session: 'preview' }) : new EdgeTextToSpeech();

export function buildApp(deps: AppDeps): FastifyInstance {
  // 프록시(NPMplus)가 붙인 X-Forwarded-For 만 믿는다. 오른쪽부터 믿는 주소를 건너뛰어 처음 나오는 믿지 않는 주소가 클라이언트라서,
  // 클라이언트가 왼쪽에 적은 값으로는 `req.ip` 를 바꿀 수 없다.
  const app = Fastify({ logger: false, trustProxy: deps.config.trustedProxies });
  const subscriber = new Subscriber(subscriberConnection(deps.redis));
  const ctx = {
    db: deps.db,
    config: deps.config,
    redis: deps.redis,
    subscriber,
    previewFetch: deps.previewFetch ?? previewFetcher({ allowHosts: new Set(), timeoutMs: 5_000 }),
    smsSender: deps.smsSender,
    now: deps.now ?? Date.now,
    idps: new Map(deps.config.oidc.map((p) => [p.name, createIdpClient(p)])),
    setupQueue: deps.setupQueue ?? { enqueue: async () => {} },
    store: deps.store ?? null,
    deletionLedger: deps.deletionLedger ?? null,
    vault: deps.vault ?? null,
    wallet: deps.wallet ?? null,
    ticketStore: deps.ticketStore ?? null,
    appStores: deps.appStores ?? [],
    reauth: deps.reauth ?? sessionReauth(deps.redis),
    relay: deps.relay ?? (deps.config.live ? new CoturnRelay(deps.config.live.turnUrls, deps.config.live.turnSecret) : null),
    computerQueue: deps.computerQueue ?? { enqueue: async () => {}, enqueueResume: async () => {} },
    chatQueue: deps.chatQueue ?? { enqueueTurn: async () => {}, enqueueChoiceConfirm: async () => {} },
    connect: deps.connect ?? loadConnectSettings(process.env),
    connectCatalog: deps.connectCatalog ?? loadConnectCatalog(process.env),
    finance: deps.finance === undefined ? financeProvider(process.env) : deps.finance,
    canRead: deps.canRead ?? (() => true),
    readerModel: deps.readerModel ?? (() => undefined),
    connectQueue: deps.connectQueue ?? { add: async () => undefined as never },
    scheduleQueue: deps.scheduleQueue ?? { add: async () => undefined as never },
    automationQueue: deps.automationQueue ?? { add: async () => undefined as never },
    calls: deps.calls ?? loadCallSettings(process.env),
    phoneContent: deps.phoneContent ?? (async () => Promise.reject(new Error('전화 내용 분류가 없다'))),
    phoneKorean: deps.phoneKorean ?? (async () => Promise.reject(new Error('전화 답을 옮길 수 없다'))),
    previewTts: deps.previewTts ?? defaultTts(deps.calls ?? loadCallSettings(process.env)),
    rooms: deps.rooms ?? null,
    voiceGateway: deps.voiceGateway ?? null,
    dictation: deps.dictation ?? null,
    voiceQueue: deps.voiceQueue ?? { add: async () => undefined as never },
    phoneQueue: deps.phoneQueue ?? { add: async () => undefined as never },
    phonebookQueue: deps.phonebookQueue ?? { add: async () => undefined as never },
    noticeQueue: deps.noticeQueue ?? { add: async () => undefined as never },
    noticeMailQueue: deps.noticeMailQueue ?? { add: async () => undefined as never },
  } as AppContext;
  const mail = deps.config.password?.mail;
  ctx.mail = mail
    ? new MailService({ sender: deps.mailSender ?? new SmtpMailSender(mail), redis: deps.redis, dailyCap: mail.dailyCap, now: ctx.now })
    : null;
  // 메일이 고장 나도 api 는 뜬다(다른 방식은 된다).
  app.addHook('onReady', async () => void ctx.mail?.start());
  app.addHook('onClose', async () => ctx.mail?.stop());
  const { noticeMails } = deps;
  if (ctx.mail && noticeMails) {
    const service = ctx.mail;
    let consumer: { close(): Promise<void> } | undefined;
    app.addHook('onReady', async () => void (consumer = noticeMails((job) => sendKeyTakenMail({ db: deps.db, redis: deps.redis, mail: service }, job))));
    app.addHook('onClose', async () => consumer?.close());
  }
  ctx.peer = {
    db: ctx.db,
    redis: ctx.redis,
    now: () => new Date(ctx.now()),
    transport: deps.peer?.transport ?? { deliver: async () => {} },
    tasks: deps.peer?.tasks ?? { create: async () => {}, cancel: async () => {} },
    changed: deps.peer?.changed,
  };
  ctx.pcHub = deps.config.pcEnabled ? new PcHub(ctx.db, ctx.redis, ctx.now, deps.pcTimings) : null;
  app.addHook('onReady', async () => {
    await ctx.pcHub?.ready;
  });
  app.addHook('onClose', async () => {
    await ctx.pcHub?.close();
    await subscriber.close();
  });
  void app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  app.get('/healthz', async (req) => ((req.query as { deep?: string }).deep ? { status: 'ok', llm: checkLlmConfig() } : { status: 'ok' }));
  // 로그인 전에도 묻는다. 낮은 판의 앱은 로그인부터 못 할 수 있다.
  app.get('/v1/app-version', async (req) => {
    const ios = (req.query as { platform?: string }).platform === 'ios';
    const { minAppVersion, appDownloadUrl, iosAppDownloadUrl } = deps.config;
    return { minVersion: ios ? minAppVersion.ios : minAppVersion.android, updateUrl: ios ? iosAppDownloadUrl : appDownloadUrl };
  });
  // 읽을 때 서버가 글을 만드는 길(명세 16 §10). 말풍선은 만들 때 옮겨 저장하고 카드는 읽는 곳(`getCardSnapshot`)에서 옮기므로 여기 넣지 않는다.
  app.addHook('preSerialization', async (req, _reply, payload) => (LOCALIZED_ROUTES.test(req.routeOptions.url ?? '') ? localizeDeep(localeOf(req.headers['accept-language']), payload, !req.routeOptions.url!.startsWith('/v1/explore')) : payload));
  registerInviteRoutes(app, ctx);
  if (ctx.config.integrity) registerIntegrityCheck(app, ctx.config.integrity);
  registerLoginRoutes(app, ctx, deps.smsSender);
  registerAppTicketRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerOnboardingRoutes(app, ctx);
  registerPickleRoutes(app, ctx);
  registerMessageRoutes(app, ctx);
  registerFeatureRoutes(app, ctx);
  registerConnectionRequestRoutes(app, ctx);
  registerConnectCatalogRoutes(app, ctx);
  registerUsageRoutes(app, ctx);
  registerRewindRoutes(app, ctx);
  registerMcpRoutes(app, ctx);
  registerFinanceRoutes(app, ctx);
  registerVoicePreviewRoutes(app, ctx);
  registerSearchRoutes(app, ctx);
  registerTaskRoutes(app, ctx);
  registerAccountRoutes(app, ctx);
  registerDeletionRoutes(app, ctx);
  registerSharingRoutes(app, ctx);
  registerGroupRoutes(app, ctx);
  registerConversationRoutes(app, ctx);
  registerReportRoutes(app, ctx);
  registerArtifactRoutes(app, ctx);
  registerAttachmentRoutes(app, ctx);
  registerProfileRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerPartnerRoutes(app, ctx);
  registerDictationRoutes(app, ctx);
  registerLinkPreviewRoutes(app, ctx);
  registerPhonebookRoutes(app, ctx);
  registerDeviceRequestRoutes(app, ctx);
  registerDeviceCalendarRoutes(app, ctx);
  registerPhoneDataRoutes(app, ctx);
  registerDeviceRoutes(app, ctx);
  registerSettingsRoutes(app, ctx);
  registerVerifiedPhoneRoutes(app, ctx, deps.smsSender);
  registerVaultRoutes(app, ctx);
  registerWalletRoutes(app, ctx);
  registerLiveRoutes(app, ctx);
  registerContactRoutes(app, ctx);
  registerPeerRoutes(app, ctx);
  registerFactRoutes(app, ctx);
  registerInviteLinkRoutes(app, ctx);
  registerConnectionRoutes(app, ctx);
  registerActionRoutes(app, ctx);
  registerMemoryRoutes(app, ctx);
  registerDiaryRoutes(app, ctx);
  registerRuleRoutes(app, ctx);
  registerScheduleRoutes(app, ctx);
  registerAutomationRoutes(app, ctx);
  registerExploreRoutes(app, ctx);
  registerCallRoutes(app, ctx);
  registerDevCallRoutes(app, ctx);
  registerPhoneCallRoutes(app, ctx);
  registerPhoneTalkRoutes(app, ctx);
  registerPhoneInboundRoutes(app, ctx);
  registerDevPhoneRoutes(app, ctx);
  if (deps.stagingModels) registerDevRealModelRoutes(app, ctx, deps.stagingModels);
  registerPcRoutes(app, ctx);
  // websocket 플러그인이 올라온 뒤에 등록돼야 라우트의 websocket 옵션이 먹는다.
  void app.register(async (scope) => {
    registerWsRoutes(scope, ctx);
    registerPcSocket(scope, ctx);
  });
  return app;
}
