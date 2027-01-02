// 음성 에이전트(`voice` 명령, 명세 07 §3). `voice` 큐의 통화마다 방에 들어가 듣고 말한다.
import { secretVaultFromEnv } from '@pickle/vault';
import { Worker } from 'bullmq';
import { createModelRouter, loadLlmConfig, loadModelProviders, withModelPurpose, withoutUsage, errorKind } from '@pickle/agent';
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { callSayChannel, createRedis, Subscriber, subscriberConnection, openStagingModels } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { createQueues, DEFAULT_PREFIX, QUEUE_VOICE, type VoiceJob } from '@pickle/queues';
import { loadWorkerConfig } from '@pickle/core/base/config.js';
import { PhraseCache, runCall, type AgentDeps } from './agent.js';
import { drain } from './drain.js';
import { GatewayStt, GatewayTts } from '@pickle/voice';
import { createLiveKitTransport } from './livekit.js';
import { createSipLines } from './sipLine.js';
import { selectTextToSpeech } from './tts.js';
import { createCallTurn } from './turn.js';
import { loadSileroVad } from './vad.js';

const CLEANUP_RETRY_MS = 5_000;
/** 앱 통화의 자리를 정하지 않았을 때 한 에이전트가 함께 받는 수. */
const VOICE_JOBS_MAX = 1000;
const settings = loadCallSettings(process.env);
if (settings.phoneInvalid.length > 0) console.warn(`[phone] 회선 값이 빠졌거나 틀려 전화를 끕니다: ${settings.phoneInvalid.join(', ')}`);
console.log(JSON.stringify({ event: 'voice_start', enabled: settings.enabled }));
if (!settings.enabled) {
  // 꺼진 배포에서 컨테이너가 다시 뜨기를 되풀이하지 않게 가만히 있는다.
  const keep = setInterval(() => {}, 60_000);
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => clearInterval(keep));
} else {
  const { gateway, livekit } = settings;
  const config = loadWorkerConfig();
  const handle = createDb(databaseUrlFromEnv());
  const redis = createRedis(config.redisUrl);
  const queues = createQueues(redis);
  const subscriber = new Subscriber(subscriberConnection(redis));
  const staging = await openStagingModels(process.env, redis);
  const router = createModelRouter(loadLlmConfig(), { providers: loadModelProviders(process.env, { staging }).providers });
  const base = { db: handle.db, redis, now: () => new Date(), router, queues };
  const detector = await loadSileroVad();
  const saying = subscriberConnection(redis);
  const typed = new Map<string, (text: string) => void>();
  saying.on('message', (channel: string, text: string) => typed.get(channel)?.(text));
  const sipLines = settings.phoneLine === 'sip' ? createSipLines(livekit!, settings.phoneSip!) : null;
  // LiveKit 이 아직 뜨는 중이면 첫 전화 때 다시 만든다. 오류에는 번호·주소가 섞일 수 있어 이름만 남긴다.
  void sipLines?.trunk().catch((e: unknown) => console.warn(JSON.stringify({ event: 'phone_trunk_failed', error: e instanceof Error ? e.name : 'unknown' })));
  // 전에 만든 수신 트렁크가 남아 있으면 번호로 걸려 온 전화가 들어온다. 지울 때까지 다시 한다.
  const removeInbound = (): void =>
    void sipLines?.removeInbound().catch((e: unknown) => {
      console.warn(JSON.stringify({ event: 'phone_inbound_remove_failed', error: e instanceof Error ? e.name : 'unknown' }));
      setTimeout(removeInbound, CLEANUP_RETRY_MS).unref();
    });
  removeInbound();
  // 주소만 있고 토큰이 없는 배치에서는 키패드 값 없이 뜬다.
  const secrets = process.env.VAULT_GATE_WORKER_TOKEN ? secretVaultFromEnv('worker') : null;
  const deps: AgentDeps = {
    ...base,
    ...(secrets ? { secrets } : {}),
    ...(sipLines ? { sipLine: (room) => sipLines.line(room), realPhone: { plan: settings.phonePlan, numberHashKey: settings.phoneSip!.numberHashKey } } : {}),
    clock: {
      now: Date.now,
      after: (ms, fn) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    },
    transport: createLiveKitTransport(livekit!),
    speech: (callId) => {
      const at = { ...gateway!, session: callId };
      return { stt: new GatewayStt(at), tts: selectTextToSpeech(settings, new GatewayTts(at)) };
    },
    detector,
    turn: createCallTurn(base),
    subscriber,
    phrases: new PhraseCache(),
    callMaxMs: settings.maxMinutes === null ? null : settings.maxMinutes * 60_000,
    ...(settings.devVoice
      ? {
          typed: async (callId: string, onText: (text: string) => void) => {
            const channel = callSayChannel(callId);
            typed.set(channel, onText);
            await saying.subscribe(channel);
            return async () => {
              typed.delete(channel);
              await saying.unsubscribe(channel);
            };
          },
        }
      : {}),
  };

  const stopping = new AbortController();
  const worker = new Worker<VoiceJob>(QUEUE_VOICE, (job) => withModelPurpose('call', () => withoutUsage('phone_call', () => runCall(deps, job.data, stopping.signal))), {
    connection: redis.duplicate(),
    prefix: DEFAULT_PREFIX,
    // 앱 통화의 자리와 실제 전화의 회선을 함께 받는다.
    // BullMQ 는 유한한 수만 받는다. 실제 자리는 게이트웨이와 LiveKit 이 막는다.
    concurrency: Math.min(settings.maxConcurrent, VOICE_JOBS_MAX) + settings.phonePlan.lines,
    // 죽은 에이전트의 통화는 api 의 청소가 닫는다. 다시 들어가지 않는다.
    maxStalledCount: 0,
  });
  worker.on('error', (e) => console.error('[voice] 큐 오류', errorKind(e)));

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      void (async () => {
        await drain(worker, stopping);
        await queues.close();
        await subscriber.close();
        saying.disconnect();
        await staging?.close();
        redis.disconnect();
        await handle.close();
        process.exit(0);
      })().catch((e) => {
        console.error('[voice] 종료 실패', errorKind(e));
        process.exit(1);
      });
    });
  }
}
