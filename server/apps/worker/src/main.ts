import './stubGuard.js';
import { lt } from 'drizzle-orm';
import { loadTravel } from '@pickle/core/travel/services.js';
import { peerWhere } from '@pickle/core/travel/where.js';
import { joinPeerApps, peerPhoneData } from '@pickle/core/peer/phoneData.js';
import { createDb, databaseUrlFromEnv, isPcTask, staffAccessLogs } from '@pickle/db';
import { checkLlmBaseUrl, checkLlmConfig, createModelRouter, loadLlmConfig, loadModelProviders } from '@pickle/agent';
import { createPeerTasks, createRedis, WsPcDirectory, NO_PEER_TASKS, type PeerDeps, openStagingModels, smsSenderDaysLeft, sweepAttachments, sweepPhonebook, sweepPhoneRecords, sweepLocations } from '@pickle/events';
import { createQueues } from '@pickle/queues';
import { DEFAULT_PREFIX } from '@pickle/queues';
import { loadCallSettings, loadConnectSettings, phoneIdentityOn, waitlistKeepDays } from '@pickle/protocol';
import { LiveKitRooms } from '@pickle/voice';
import { HttpLauncher, KernelFs, NekoLiveStream, stillThere, whileMine } from '@pickle/computer';
import { MinioStore, minioConfigFromEnv } from '@pickle/storage';
import { dbLoginStateRows, NodeLoginStateStore, secretVaultFromEnv } from '@pickle/vault';
import { storeOutputs } from '@pickle/core/task/artifacts.js';
import { httpFileExtractor } from '@pickle/core/base/httpFileExtractor.js';
import type { Features } from '@pickle/core/base/feature.js';
import { scheduledListFeature } from '@pickle/core/chat/scheduledList.js';
import { automationFeature } from './automation/feature.js';
import { lookUpFeature } from './chat/lookUp.js';
import { FEATURES, TOOL_FEATURES } from './features.js';
import { unavailableComputer } from './computer/computer.js';
import { LauncherComputer, launcherWorkspace } from './computer/launcherComputer.js';
import { createSpeaker } from '@pickle/core/peer/speaker.js';
import { peerLookUp } from './connect/lookUp.js';
import { sweepLoginStates } from './computer/loginState.js';
import { createPush } from '@pickle/core/notify/push.js';
import { PROGRESS_TICK_MS, reconcileTaskProgress } from '@pickle/core/notify/progress.js';
import { requeueTurns } from '@pickle/core/chat/chat.js';
import { closeOrphanCodeWaits, closeOrphanTakeovers, closeStaleTasks, recoverInterruptedTasks, requeueQueuedTasks, requeueResumes, sweepOrphanComputers } from './run/recovery.js';
import { loadWorkerConfig } from '@pickle/core/base/config.js';
import { silenceTracing } from './run/graph/run.js';
import { phonebookFeature } from '@pickle/core/base/phonebookFeature.js';
import { callFeatures } from '@pickle/core/phone/features.js';
import { recoverSetups } from './setup.js';
import { shutdown } from './shutdown.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { discardOneTime } from './purchase/vaultFill.js';
import { taskRunLock } from './run/userLocks.js';
import { startWorkers } from './workers.js';
import { withinAccess } from './purchase/vaultAccess.js';
import { RevokeLocked, sweepDeletions, type DeletionDeps } from './account/deletion.js';
import { deletionSettings, openLedger } from './account/settings.js';
import { ConnectionClosed, revokeGoogle } from '@pickle/core/connect/google.js';
import { McpClosed, releaseRecord } from '@pickle/core/mcp/connection.js';
import { guardedFetch } from '@pickle/core/mcp/fetch.js';
import { findUserServer, isUserServerId, userServerConfig } from '@pickle/core/mcp/userServers.js';
import { mcpSettings } from '@pickle/core/mcp/tools.js';
import { financeProvider } from '@pickle/core/connect/finance/index.js';
import { walletProvider } from '@pickle/core/purchase/wallet.js';
import { peerFinance } from '@pickle/core/connect/finance/peer.js';
import { revokeFinance } from '@pickle/core/connect/finance/token.js';
import { listedServers } from '@pickle/core/mcp/listed.js';
import { peerMcpApps } from '@pickle/core/mcp/peer.js';
import { peerPhoneContacts } from '@pickle/core/peer/phoneContacts.js';
import type { VaultRecord } from '@pickle/vault';

const llmBase = checkLlmBaseUrl();
if (!llmBase.ok) {
  console.error(`[worker] ${llmBase.reason}`);
  process.exit(1);
}
if (llmBase.line) console.log(`[worker] ${llmBase.line}`);
// 그래프 라이브러리를 쓰기 전에 지운다.
silenceTracing();
const config = loadWorkerConfig();
const handle = createDb(databaseUrlFromEnv());
const redis = createRedis(config.redisUrl);
const queues = createQueues(redis, { isPc: (taskId) => isPcTask(handle.db, taskId) });
const llm = loadLlmConfig();
const llmCheck = checkLlmConfig();
console.log(JSON.stringify({ event: 'llm_config', ...llmCheck }));
if (!llmCheck.ok) console.warn(`[worker] 모델 자격이 없다(${llmCheck.reason}; 빠진 키: ${llmCheck.missing.join(', ')}) — 대화에는 안내 말풍선만 나간다`);
const stagingModels = await openStagingModels(process.env, redis);
const extra = loadModelProviders(process.env, { staging: stagingModels });
console.log(`[worker] ${extra.line}`);
const router = createModelRouter(llm, { providers: extra.providers });
const minio = minioConfigFromEnv();
const store = minio ? new MinioStore(minio) : undefined;
if (!store) console.warn('[worker] MINIO_ENDPOINT 가 없다 — 결과 md 를 보관하지 않는다');
/** 없으면 첨부는 사진만 연다(명세 15 §3.6). */
const extractor = process.env.EXTRACTOR_URL?.trim() ? httpFileExtractor(process.env.EXTRACTOR_URL.trim()) : undefined;
const ledger = openLedger();
const deletionSetup = deletionSettings(process.env, config.launcherUrl);
if (deletionSetup.enabled) {
  if (deletionSetup.missing.length > 0) throw new Error(`계정 삭제를 켰는데 환경 변수가 없다: ${deletionSetup.missing.join(', ')}`);
  await ledger!.assertObjectLock();
}
// launcher 가 있으면 작업마다 컴퓨터를 띄운다. 없으면 컴퓨터 도구를 모델에 보이지 않고 대화만 한다.
const launcher = config.launcherUrl ? new HttpLauncher({ baseUrl: config.launcherUrl, timeoutMs: 120_000 }) : undefined;
if (!launcher) console.warn('[worker] 작업 컴퓨터가 꺼져 있다(COMPUTER_ENABLED=0 이거나 LAUNCHER_URL 이 없다) — 컴퓨터 작업 없이 대화만 한다');
// `VAULT_GATE_URL` 이 없는 배포는 비밀 도구를 끈다.
const secrets = secretVaultFromEnv('worker');
const vault = secrets ? withinAccess(secrets, handle.db) : undefined;
const loginStates = vault && store ? new NodeLoginStateStore({ rows: dbLoginStateRows(handle.db), objects: store, vault }) : undefined;
// `LIVE_PUBLIC_URL` 이 없는 배포는 직접 조작 도구를 끈다.
const live = launcher && config.live ? { ...config.live, host: launcher, stream: new NekoLiveStream({ fs: (ep) => new KernelFs({ baseUrl: `http://${ep.host}:${ep.apiPort}`, ...(ep.id ? { fetch: whileMine(() => stillThere(launcher, ep.id!)) } : {}) }) }) } : undefined;
// 큐를 받기 전에: 끊긴 작업을 닫고 주인 없는 컨테이너·네트워크를 지운다.
const recovery = await recoverInterruptedTasks({ db: handle.db, redis, launcher });
if (recovery.interrupted.length + recovery.removed.length > 0) console.log(`[worker] 정리 — 중단 ${recovery.interrupted.length}건, 컴퓨터 ${recovery.removed.length}개 지움`);
// 승인한 부탁은 컴퓨터 작업이라, launcher 가 없는 배포에는 부탁 도구를 주지 않는다.
const peerTasks = launcher ? createPeerTasks({ computerQueue: queues.computerQueue }) : NO_PEER_TASKS;
// 주 대화의 용건 도구(talk_to_contact·cancel_errand)가 새 용건을 `peer` 줄에 넣는다.
const peer: PeerDeps = { db: handle.db, redis, now: () => new Date(), transport: queues.peerTransport, tasks: peerTasks, changed: queues.peerChanged };
const push = createPush(handle.db, process.env, redis);
const pcDirectory = config.pcEnabled ? new WsPcDirectory(handle.db, redis) : undefined;
const pc = pcDirectory ? { directory: pcDirectory, guardNaverSecurity: process.env.NAVER_SETUP_ENABLED === '1' } : undefined;
// 여섯째 조각(연결·예약)과 일곱째 조각(통화)은 각각 설정이 켜진 배포에만 올린다.
const connect = loadConnectSettings(process.env);
// 금융 계좌는 업체를 고른 배포에만(명세 21 §16.36).
const finance = financeProvider(process.env);
const wallet = walletProvider(process.env, redis);
const calls = loadCallSettings(process.env);
if (calls.phoneInvalid.length > 0) console.warn(`[phone] 회선 값이 빠졌거나 틀려 전화를 끕니다: ${calls.phoneInvalid.join(', ')}`);
// 자동화는 연결과 같은 배포에만 올린다. 끈 채로도 올려야 안 끝난 실행을 닫는다(명세 11 §14).
const automations = connect.enabled ? [automationFeature({ enabled: process.env.AUTOMATIONS_ENABLED === '1', watchers: FEATURES.flatMap((f) => f.watchers ?? []) })] : [];
// 번호 연락처는 연결·통화와 따로 켠다(명세 15 §6).
const phonebookKey = process.env.PHONEBOOK_KEY?.trim() || undefined;
// 목록은 예약·자동화 뒤에 둔다: 같은 응답에서 만들고 지운 것이 담긴다.
const travelPlace = loadTravel(process.env).place;
const featureList = [...(connect.enabled ? [...FEATURES, ...automations, scheduledListFeature] : [lookUpFeature]), ...(phonebookKey ? [phonebookFeature(phonebookKey)] : []), ...(calls.enabled ? callFeatures({ settings: calls, queues, computer: !!launcher, ...(phonebookKey ? { phonebookKey } : {}) }) : []), ...TOOL_FEATURES];
const features: Features = { list: featureList, deps: { db: handle.db, redis, now: () => new Date(), router, push, connect, queues, phonebook: !!phonebookKey, finance, ...(vault ? { vault } : {}), ...(store ? { store } : {}), ...(extractor ? { extractor } : {}) } };
const workers = startWorkers({
  db: handle.db,
  redis,
  ...(wallet ? { wallet } : {}),
  chatConcurrency: config.chatConcurrency,
  push,
  features,
  permission: config.permission,
  computerConcurrency: config.computerSlots,
  slotlessConcurrency: config.slotlessTasks,
  router,
  speaker: createSpeaker({
    db: handle.db,
    redis,
    router,
    ...(connect.enabled ? { connected: { providers: connect.personalDataProviders, read: (userId, args) => peerLookUp(features.deps, userId, args), ...(travelPlace ? { where: peerWhere(features.deps, travelPlace) } : {}), apps: joinPeerApps(peerMcpApps(features.deps, mcpSettings), peerPhoneData(features.deps), peerFinance(features.deps)), ...(phonebookKey ? { contacts: peerPhoneContacts(handle.db, phonebookKey) } : {}) } } : {}),
  }),
  peerTasks,
  ...(phonebookKey && phoneIdentityOn(process.env) ? { phoneIdentityKey: phonebookKey } : {}),
  ...(store ? { store } : {}),
  ...(extractor ? { extractor } : {}),
  ...(vault ? { vault } : {}),
  ...(live ? { live } : {}),
  ...(loginStates ? { loginStates } : {}),
  resumeQueue: queues.computerQueue,
  ...(pc ? { pc, pcQueue: queues.pcQueue } : {}),
  computer: launcher ? new LauncherComputer({ launcher, ...(store ? { outputsFor: (u) => storeOutputs(store, u) } : {}) }) : unavailableComputer,
  ...(launcher ? { workspace: launcherWorkspace(launcher) } : {}),
  runTurn: createTurnRunner(router, { peer, noticeQueue: queues.notice, vault: !!vault, ...(process.env.ACCOUNT_DELETION_ENABLED === '1' ? { accountDeletion: true } : {}), ...(store ? { files: { store, ...(extractor ? { extractor } : {}) } } : {}), features, ...(launcher ? { computerQueue: queues.computerQueue } : {}), ...(pc ? { pc: true } : {}) }),
});

// 용건의 만료·24시간 알림·빠진 차례(명세 05 §5).
const progressSender = setInterval(() => void reconcileTaskProgress({ db: handle.db, redis, push }).catch((e) => console.error('[worker] 진행 알림 실패', e)), PROGRESS_TICK_MS);
const peerSweeper = setInterval(() => void workers.sweepPeer().catch((e) => console.error('[worker] 용건 정리 실패', e)), 60_000);
peerSweeper.unref();

const birthdaySweeper = setInterval(() => void workers.sweepBirthdays().catch((e) => console.error('[worker] 생일 알림 실패', (e as Error).name)), 10 * 60_000);
birthdaySweeper.unref();

// 시험 시계(DEV_CLOCK_ALLOW)를 켠 곳은 당긴 예약을 바로 집게 간격을 줄일 수 있다.
const sweepMs = (process.env.DEV_CLOCK_ALLOW === '1' && Number(process.env.FEATURE_SWEEP_MS)) || 30_000;
const featureSweeper = setInterval(() => void workers.sweepFeatures(), sweepMs);
featureSweeper.unref();

// 세팅 단계에서 멈춘 사용자를 다시 줄 세운다(jobId 가 같아 이미 줄 서 있으면 겹치지 않는다).
const recovered = await recoverSetups(handle.db, queues.setupQueue.enqueue);
console.log(`[worker] 시작 — 세팅 재개 ${recovered}명`);

// 지우기가 한 번 실패해 남은 컨테이너가 동시 실행 칸을 TTL 까지 잡지 않게 주기적으로 거둔다.
const sweeper = launcher ? setInterval(() => void sweepOrphanComputers({ db: handle.db, launcher }), 60_000) : undefined;
sweeper?.unref();
// 답은 확정됐는데 재개 job 이 없는 작업은 다시 줄 세운다.
const requeue = () => void requeueResumes({ db: handle.db, queue: queues.computerQueue }).catch((e) => console.error('[worker] 재개 다시 넣기 실패', e));
requeue();
// job 을 잃은 대기 작업도 다시 줄 세운다.
const requeueTasks = () => void requeueQueuedTasks({ db: handle.db, queue: queues.computerQueue }).catch((e) => console.error('[worker] 대기 작업 다시 넣기 실패', e));
requeueTasks();
// 저장만 되고 차례가 들어가지 못한 말도 다시 줄 세운다.
const requeueChat = () => void requeueTurns({ db: handle.db, redis, queue: queues.chatQueue }).catch((e) => console.error('[worker] 대화 차례 다시 넣기 실패', e));
requeueChat();
// 인증번호를 기다리던 worker 가 죽었으면 그 카드를 닫고 작업을 잇는다(죽은 worker 의 잠금이 풀린 뒤에 잡힌다).
const taskLock = taskRunLock(redis);
const closeCodes = () => void closeOrphanCodeWaits({ db: handle.db, redis, lock: taskLock, queue: queues.computerQueue }).catch((e) => console.error('[worker] 인증번호 대기 정리 실패', e));
closeCodes();
// 직접 조작을 기다리던 worker 가 죽었으면 컨테이너를 지우고 작업을 닫는다. live 설정을 끈 뒤에도 남은 것은 거둔다.
const closeTakeovers = () => void (launcher && closeOrphanTakeovers({ db: handle.db, redis, lock: taskLock, launcher }).catch((e) => console.error('[worker] 직접 조작 정리 실패', e)));
closeTakeovers();
// 작업이 끝났는데 남은 맡긴 값(작업 밖에서 닫힌 것·지우기 실패)은 같은 간격으로 거둔다.
const requeuer = setInterval(() => {
  requeue();
  requeueTasks();
  requeueChat();
  closeCodes();
  closeTakeovers();
  void workers.sweepPc().catch((e) => console.error('[worker] PC 정리 실패', e));
  if (loginStates) void sweepLoginStates({ db: handle.db, store: loginStates }).catch((e) => console.error('[worker] 만료된 로그인 상태 지우기 실패', (e as Error).name));
  if (vault) void discardOneTime(handle.db, vault).catch((e) => console.error('[worker] 맡긴 값 거두기 실패', (e as Error).name));
  // 직원 열람 기록은 1년 둔다(명세 21 §16.24).
  void handle.db.delete(staffAccessLogs).where(lt(staffAccessLogs.createdAt, new Date(Date.now() - 365 * 24 * 60 * 60_000))).catch((e) => console.error('[worker] 열람 기록 정리 실패', (e as Error).name));
  if (store) void sweepAttachments({ db: handle.db, redis, store }, new Date()).catch((e) => console.error('[worker] 첨부 정리 실패', (e as Error).name));
}, 60_000);
requeuer.unref();
// 다른 worker 가 죽으며 남긴 작업은 소식이 끊긴 뒤에야 끊긴 것으로 보이니, 시작 때 한 번이 아니라 주기적으로 닫는다.
const staleCloser = setInterval(() => void closeStaleTasks({ db: handle.db, redis }).catch((e) => console.error('[worker] 끊긴 작업 닫기 실패', e)), 60_000);
staleCloser.unref();

// 계정 삭제의 뒤처리(명세 16 §7). 스위치를 꺼도 이미 접수한 것은 끝낸다.
const revoke = vault && connect.google
  ? async (row: Parameters<NonNullable<DeletionDeps['revoke']>>[0]) => {
      const revoked = await revokeGoogle({ vault, connect }, row, '계정 삭제').catch((e: unknown) => {
        throw e instanceof ConnectionClosed && e.reason === 'locked' ? new RevokeLocked() : e;
      });
      if (!revoked) throw new Error('revoke');
    }
  : undefined;
const mcpFetch = guardedFetch(mcpSettings);
const mcpUserFetch = guardedFetch(mcpSettings.user);
const revokeMcp = vault
  ? async (row: Parameters<NonNullable<DeletionDeps['revokeMcp']>>[0]) => {
      const added = isUserServerId(row.serverId) ? await findUserServer(handle.db, row.userId, row.serverId) : null;
      const server = added ? userServerConfig(added) : (await listedServers(handle.db, mcpSettings, [row.serverId])).find((s) => s.id === row.serverId);
      await releaseRecord(vault, { userId: row.userId, record: row.keyRecord as VaultRecord, server, fetch: added ? mcpUserFetch : mcpFetch, revoke: true, context: '계정 삭제', env: mcpSettings.env }).catch((e: unknown) => {
        throw e instanceof McpClosed && e.reason === 'locked' ? new RevokeLocked() : e;
      });
    }
  : undefined;
const revokeFinanceAccount = vault && finance
  ? async (row: Parameters<NonNullable<DeletionDeps['revokeFinance']>>[0]) => {
      await revokeFinance({ vault, finance }, row, '계정 삭제').catch((e: unknown) => {
        throw e instanceof ConnectionClosed && e.reason === 'locked' ? new RevokeLocked() : e;
      });
    }
  : undefined;
const noLedger: DeletionDeps['ledger'] = { get: async () => null, put: async () => Promise.reject(new Error('ledger_missing')) };
const deletion: DeletionDeps = { db: handle.db, redis, now: () => new Date(), prefix: DEFAULT_PREFIX, peer, ledger: ledger ?? noLedger, ...(calls.livekit ? { rooms: new LiveKitRooms(calls.livekit) } : {}), ...(store ? { store } : {}), ...(launcher ? { launcher } : {}), ...(loginStates ? { loginStates } : {}), ...(revoke ? { revoke } : {}), ...(revokeMcp ? { revokeMcp } : {}), ...(revokeFinanceAccount ? { revokeFinance: revokeFinanceAccount } : {}) };
let deleting = false;
const deletionSweeper = setInterval(() => {
  if (deleting) return;
  deleting = true;
  void sweepDeletions(deletion)
    .catch((e) => console.error('[worker] 계정 삭제 실패', (e as Error).name))
    .finally(() => (deleting = false));
}, 10_000);
deletionSweeper.unref();
const sweepPhone = () => void sweepPhoneRecords(handle.db, new Date(), waitlistKeepDays(process.env)).catch((e) => console.error('[worker] 문자 발송 기록 정리 실패', (e as Error).name));
const phoneSweeper = setInterval(sweepPhone, 3600_000);
const locationSweeper = setInterval(() => void sweepLocations(handle.db, new Date()).catch((e) => console.error('[worker] 지난 위치 지우기 실패', (e as Error).name)), 10 * 60_000);
locationSweeper.unref();
phoneSweeper.unref();
sweepPhone();
// 이미 저장한 주소록 채우기, 상한에 밀린 번호, 놓친 맞추기(명세 17 §5·§8).
const sweepBooks = () => {
  if (!phonebookKey || !phoneIdentityOn(process.env)) return;
  void sweepPhonebook({ ...peer, secret: phonebookKey }).catch((e) => console.error('[worker] 주소록 맞추기 실패', (e as Error).name));
};
const bookSweeper = setInterval(sweepBooks, 3600_000);
bookSweeper.unref();
sweepBooks();
// 잔액을 보는 것은 업체 어댑터가 생기면 여기에 더한다.
const warnSender = () => {
  const days = smsSenderDaysLeft(process.env, Date.now());
  if (days !== null && days < 30) console.warn(`[sms] 발신번호 만료까지 ${days}일`);
};
const senderWarner = setInterval(warnSender, 24 * 3600_000);
senderWarner.unref();
warnSender();

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    if (sweeper) clearInterval(sweeper);
    clearInterval(staleCloser);
    clearInterval(progressSender);
    clearInterval(peerSweeper);
    clearInterval(requeuer);
    clearInterval(deletionSweeper);
    clearInterval(phoneSweeper);
    clearInterval(bookSweeper);
    clearInterval(senderWarner);
    if (featureSweeper) clearInterval(featureSweeper);
    // 새 작업을 받지 않고, 돌던 작업이 끝나면 닫는다.
    void shutdown({
      steps: [
        ['workers', () => workers.close()],
        ['queues', () => queues.close()],
        ['pc', async () => pcDirectory?.close()],
        ['staging-models', async () => stagingModels?.close()],
        ['redis', () => redis.quit()],
        ['db', () => handle.close()],
      ],
      active: workers.active,
      redis,
    }).then((code) => process.exit(code));
  });
}
