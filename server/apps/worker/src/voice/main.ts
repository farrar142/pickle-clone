// 음성 에이전트(`voice` 명령, 명세 07 §3). `voice` 큐의 통화마다 방에 들어가 듣고 말한다.
import { Worker, type Job } from 'bullmq';
import { createModelRouter, loadLlmConfig, loadModelProviders, withModelPurpose, errorKind } from '@pickle/agent';
import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { callSayChannel, createRedis, Subscriber, subscriberConnection, openStagingModels } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { createQueues, DEFAULT_PREFIX, QUEUE_VOICE, type InboundVoiceJob, type VoiceJob } from '@pickle/queues';
import { loadWorkerConfig } from '../config.js';
import { PhraseCache, runCall, type AgentDeps } from './agent.js';
import { GatewayStt, GatewayTts } from './gateway.js';
import { runInbound } from './inboundCall.js';
import { createLiveKitTransport } from './livekit.js';
import { createSipLines } from './sipLine.js';
import { selectTextToSpeech } from './tts.js';
import { createCallTurn } from './turn.js';
import { loadSileroVad } from './vad.js';

const INBOUND_RETRY_MS = 5_000;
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
  // 수신은 걸려 오기 전에 있어야 해서 될 때까지 다시 한다.
  const inbound = (): void =>
    void sipLines?.inbound().catch((e: unknown) => {
      console.warn(JSON.stringify({ event: 'phone_inbound_setup_failed', error: e instanceof Error ? e.name : 'unknown' }));
      setTimeout(inbound, INBOUND_RETRY_MS).unref();
    });
  inbound();
  const deps: AgentDeps = {
    ...base,
    ...(sipLines ? { sipLine: (room) => sipLines.line(room), realPhone: { plan: settings.phonePlan, numberHashKey: settings.phoneSip!.numberHashKey, inbound: !!settings.phoneSip!.inboundTls } } : {}),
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
  const run = (job: Job<VoiceJob | InboundVoiceJob>) =>
    job.name === 'inbound' ? runInbound(deps, job.data, stopping.signal) : runCall(deps, job.data as VoiceJob, stopping.signal);
  const worker = new Worker<VoiceJob | InboundVoiceJob>(QUEUE_VOICE, (job) => withModelPurpose('call', () => run(job)), {
    connection: redis.duplicate(),
    prefix: DEFAULT_PREFIX,
    // 앱 통화의 자리와 실제 전화의 회선을 함께 받는다.
    concurrency: settings.maxConcurrent + settings.phonePlan.lines,
    // 죽은 에이전트의 통화는 api 의 청소가 닫는다. 다시 들어가지 않는다.
    maxStalledCount: 0,
  });
  worker.on('error', (e) => console.error('[voice] 큐 오류', errorKind(e)));

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      stopping.abort();
      void (async () => {
        await worker.close();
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
