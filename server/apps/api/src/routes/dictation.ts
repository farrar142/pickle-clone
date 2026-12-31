// 받아쓰기 `/v1/dictation`(명세 15 §5). 소리와 글은 파일에도 DB 에도 로그에도 남기지 않는다.
import { randomUUID } from 'node:crypto';
import { ensureUsage } from '@pickle/events';
import { DICTATION_LIMITS, voiceFull, type DictationSession } from '@pickle/protocol';
import type { SpeechToText, VoiceGateway } from '@pickle/voice';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';

export interface DictationDeps {
  gateway: VoiceGateway;
  /** `session` 은 게이트웨이의 자리 id 다. */
  stt(session: string): SpeechToText;
}

/** 인식이 열린 뒤 글이 오기까지. */
const FINAL_MS = 30_000;

const unavailable = () => new ApiError(503, 'dictation_unavailable', '지금은 받아 적을 수 없어요.');

async function transcribe(stt: SpeechToText, lang: string, pcm: Int16Array): Promise<string> {
  const session = await stt.open(lang);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('stt_timeout')), FINAL_MS);
      session.onFinal(resolve);
      session.onError(reject);
      session.push(pcm);
      session.end();
    });
  } finally {
    clearTimeout(timer);
    session.close();
  }
}

export function registerDictationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const auth = requireAuth(ctx);
  const { dictation } = ctx;
  const limiter = new RateLimiter(DICTATION_LIMITS.perMinute, 60_000, ctx.now);
  const device: DictationSession = { mode: 'device', maxSeconds: DICTATION_LIMITS.maxSeconds };

  app.post('/v1/dictation/session', { preHandler: auth }, async (req): Promise<DictationSession> => {
    if (!dictation || limiter.peek(req.auth!.userId) !== null) return device;
    const voice = await dictation.gateway.health().catch(() => null);
    if (!voice || voiceFull(voice, 0)) return device;
    // 소진이면 서버 인식을 쓰지 않는다(명세 21 §3). 서버 인식을 못 쓸 때는 티켓을 쓰지 않는다.
    if (!(await ensureUsage(ctx.db, ctx.redis, req.auth!.userId, new Date(ctx.now())))) return device;
    // 올리기만 시키고 기다리지 않는다. 못 올려도 글을 받을 때 다시 올린다.
    void dictation.gateway.load({ tts: false }).catch(() => {});
    return { mode: 'server', maxSeconds: DICTATION_LIMITS.maxSeconds, loading: !voice.loaded };
  });

  void app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post('/v1/dictation', { preHandler: auth, bodyLimit: DICTATION_LIMITS.maxBytes }, async (req, reply) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0 || body.length % 2) return sendError(reply, new ApiError(400, 'bad_request', '소리를 읽지 못했어요.'));
      if (!dictation) return sendError(reply, unavailable());
      const wait = limiter.hit(req.auth!.userId);
      if (wait !== null) {
        return sendError(reply, new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
      }
      const lang = (req.query as { lang?: string }).lang ?? '';
      // 버퍼의 자리가 짝수가 아닐 수 있어 새 배열에 옮긴다.
      const pcm = new Int16Array(body.length / 2);
      new Uint8Array(pcm.buffer).set(body);
      try {
        const text = await transcribe(dictation.stt(`dict:${randomUUID()}`), /^[a-z]{2}$/.test(lang) ? lang : 'ko', pcm);
        return { text: text.trim() };
      } catch (e) {
        console.warn('dictation failed', e instanceof Error ? e.name : 'unknown');
        return sendError(reply, unavailable());
      }
    });
  });
}
