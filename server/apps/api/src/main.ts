import './stubGuard.js';
import { walletProvider } from '@pickle/core/purchase/wallet.js';
import { ticketStoreFromEnv } from '@pickle/core/purchase/ticketStore.js';
import { appStoresFromEnv } from '@pickle/core/purchase/appStores.js';
import { billUsage } from '@pickle/core/base/usage.js';
import { checkLlmConfig, createModelRouter, loadLlmConfig, loadModelProviders, phoneAnswerKorean, phoneContentAllowed, pickRouter, providerRouting, readerModel, readerProviders } from '@pickle/agent';
import { createDb, databaseUrlFromEnv, isPcTask } from '@pickle/db';
import { createPeerTasks, createRedis, openStagingModels } from '@pickle/events';
import { loadCallSettings, loadConnectSettings } from '@pickle/protocol';
import { createQueues, startNoticeMailWorker } from '@pickle/queues';
import { GatewayStt, HttpVoiceGateway, LiveKitRooms } from '@pickle/voice';
import { dbLoginStateRows, NodeLoginStateStore, secretVaultFromEnv, useLogReaderFromEnv } from '@pickle/vault';
import { MinioStore, minioConfigFromEnv } from '@pickle/storage';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { assertSubjectKeys, countLockedOutUsers } from './login/adapters.js';

// 컨테이너 안에서는 0.0.0.0:8080. 바깥에는 compose 가 127.0.0.1 로만 연다.
const host = process.env.API_HOST ?? '127.0.0.1';
const port = Number(process.env.API_PORT ?? 8080);

const config = loadConfig();
const handle = createDb(databaseUrlFromEnv());
const redis = createRedis(config.redisUrl);
const queues = createQueues(redis, { isPc: (taskId) => isPcTask(handle.db, taskId) });
const minio = minioConfigFromEnv();
if (!minio) console.warn('[api] MINIO_ENDPOINT 가 없다 — 보관함 본문(render·download)은 503');
if (config.accountDeletion && (!minio || !process.env.ACCOUNT_DELETION_BUCKET)) throw new Error('ACCOUNT_DELETION_ENABLED=1 이면 MINIO_ENDPOINT 와 ACCOUNT_DELETION_BUCKET 이 있어야 한다');
const deletionLedger = minio && process.env.ACCOUNT_DELETION_BUCKET ? new MinioStore({ ...minio, bucket: process.env.ACCOUNT_DELETION_BUCKET }, { createBucket: false }) : undefined;
const llmCheck = checkLlmConfig();
console.log(JSON.stringify({ event: 'llm_config', ...llmCheck }));
if (!llmCheck.ok) console.warn(`[api] 모델 설정이 비어 있다 — 빠진 키: ${llmCheck.missing.join(', ')}`);
const store = minio ? new MinioStore(minio) : null;
// `VAULT_GATE_URL` 이 없으면 비밀 보관은 꺼진다. 로그인 상태를 지우려면 객체 저장소가 필요하다.
const secrets = secretVaultFromEnv('api');
if (secrets && !store) console.warn('[api] MINIO_ENDPOINT 가 없다 — 비밀 보관은 404');
const logs = useLogReaderFromEnv();
const vault = secrets && logs && store ? { secrets, logs, loginStates: new NodeLoginStateStore({ rows: dbLoginStateRows(handle.db), objects: store, vault: secrets }) } : null;
// 읽는 모델이 없는 사용자에게는 메일·일정 연결을 열지 않는다. worker 와 같은 env 를 본다.
const connect = loadConnectSettings(process.env);
const stagingModels = await openStagingModels(process.env, redis);
const models = loadModelProviders(process.env, { staging: stagingModels });
const routing = providerRouting(models.providers);
const router = createModelRouter(loadLlmConfig(), { providers: models.providers });
const canRead = (userId: string) => readerProviders(routing, userId, connect.personalDataProviders).length > 0;
const modelOfReader = (userId: string) => readerModel(routing, userId, connect.personalDataProviders, process.env);
const calls = loadCallSettings(process.env);
if (calls.phoneInvalid.length > 0) console.warn(`[phone] 회선 값이 빠졌거나 틀려 전화를 끕니다: ${calls.phoneInvalid.join(', ')}`);
// 통화가 꺼져 있으면 방·게이트웨이를 넘기지 않는다(`livekit`·`gateway` 는 켜졌을 때만 있다).
const voice = calls.livekit && calls.gateway ? { rooms: new LiveKitRooms(calls.livekit), voiceGateway: new HttpVoiceGateway(calls.gateway) } : {};
// 받아쓰기는 통화를 꺼도 게이트웨이 값만 있으면 쓴다.
const gatewayUrl = process.env.VOICE_API_URL?.trim().replace(/\/+$/, '') ?? '';
const gatewayToken = process.env.VOICE_API_TOKEN?.trim() ?? '';
const dictation = gatewayUrl && gatewayToken
  ? { gateway: new HttpVoiceGateway({ url: gatewayUrl, token: gatewayToken }), stt: (session: string, partial?: boolean) => new GatewayStt({ url: gatewayUrl, token: gatewayToken, session, partial }) }
  : null;
const billing = { db: handle.db, redis };
const wallet = walletProvider(process.env, redis);
const ticketStore = ticketStoreFromEnv(process.env);
const app = buildApp({ ...(wallet ? { wallet } : {}), appStores: appStoresFromEnv(process.env), ...(ticketStore ? { ticketStore } : {}), ...(dictation ? { dictation } : {}), stagingModels, calls, phoneContent: (userId, content) => billUsage(billing, userId, () => phoneContentAllowed(pickRouter(router, userId).router, content)), phoneKorean: (userId, asked) => billUsage(billing, userId, () => phoneAnswerKorean(pickRouter(router, userId).router, asked)), ...voice, connect, canRead, readerModel: modelOfReader, db: handle.db, config, redis, ...(store ? { store } : {}), ...(deletionLedger ? { deletionLedger } : {}), ...(vault ? { vault } : {}), setupQueue: queues.setupQueue, chatQueue: queues.chatQueue, computerQueue: queues.computerQueue, connectQueue: queues.connect, scheduleQueue: queues.schedule, automationQueue: queues.automations, voiceQueue: queues.voice, phoneQueue: queues.phone, phonebookQueue: queues.phonebook, noticeQueue: queues.notice, noticeMailQueue: queues.noticeMail, noticeMails: (run) => startNoticeMailWorker(redis, run), peer: { transport: queues.peerTransport, tasks: createPeerTasks({ computerQueue: queues.computerQueue }), changed: queues.peerChanged } });
await assertSubjectKeys(handle.db, config);
// 켠 서버는 삭제 장부 버킷이 잠겨 있어야 뜬다.
if (config.accountDeletion) await deletionLedger!.assertObjectLock();
await app.listen({ host, port });
void countLockedOutUsers(handle.db, config.loginMethods)
  .then((count) => count > 0 && console.warn(JSON.stringify({ event: 'login_locked_out_accounts', count })))
  .catch((e: { code?: string }) => console.error('[api] 로그인 계정 수 확인 실패', e.code));

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    void app
      .close()
      .then(() => queues.close())
      .then(() => stagingModels?.close())
      .then(() => redis.quit())
      .then(() => handle.close())
      .then(() => process.exit(0));
  });
}
