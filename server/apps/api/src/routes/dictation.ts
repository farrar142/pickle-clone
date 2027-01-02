// 받아쓰기 `/v1/dictation`(명세 15 §5). 소리와 글은 파일에도 DB 에도 로그에도 남기지 않는다.
import { randomUUID } from 'node:crypto';
import { DICTATION_MAX_SECONDS_CEILING, ensureUsage, limitNow } from '@pickle/events';
import { DICTATION_BYTES_PER_SECOND, DICTATION_LIMITS, dictationMaxSeconds, voiceFull, sttLanguage, type DictationSession } from '@pickle/protocol';
import type { SpeechToText, SttSession, VoiceGateway } from '@pickle/voice';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';

export interface DictationDeps {
  gateway: VoiceGateway;
  /** `session` 은 게이트웨이의 자리 id 다. `partial` 이면 중간 글을 받는다. */
  stt(session: string, partial?: boolean): SpeechToText;
}

/** 인식이 열린 뒤 글이 오기까지. */
const FINAL_MS = 60_000;
/** 최대 길이를 다 말한 뒤에도 끝내지 않은 이어 올리기를 닫는다. */
const STREAM_GRACE_MS = 30_000;

/** 길이의 한도가 아무리 커도 넘지 않는 바이트. */
const CEILING_BYTES = DICTATION_MAX_SECONDS_CEILING * DICTATION_BYTES_PER_SECOND;
/** 본문의 여유. */
const BODY_SLACK = 64 * 1024;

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

const langOf = (raw: string | undefined) => (/^[a-z]{2}(-|$)/i.test(raw ?? '') ? sttLanguage(raw!) : 'ko');

/** 이어 올리는 받아쓰기 하나. 올린 PCM 을 인식기로 넘기고 글을 내려보낸다. 아무것도 남기지 않는다. */
function pipe(socket: WebSocket, open: () => Promise<{ stt: SttSession; seconds: number } | null>): void {
  let stt: SttSession | null = null;
  const early: Buffer[] = [];
  let earlyBytes = 0;
  let room = 0;
  let ended = false;
  let timer: NodeJS.Timeout | undefined;
  const say = (frame: object) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame));
  };
  const fail = () => {
    say({ type: 'error' });
    socket.close(1011);
  };
  const push = (chunk: Buffer) => {
    const data = chunk.subarray(0, room);
    room -= data.length;
    if (!data.length) return;
    // 버퍼의 자리가 짝수가 아닐 수 있어 새 배열에 옮긴다.
    const pcm = new Int16Array(data.length >> 1);
    new Uint8Array(pcm.buffer).set(data.subarray(0, pcm.length * 2));
    stt!.push(pcm);
  };
  const finish = () => {
    clearTimeout(timer);
    timer = setTimeout(fail, FINAL_MS);
    stt!.end();
  };
  const startedAt = Date.now();
  const deadline = (seconds: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => socket.close(1008), Math.max(0, startedAt + seconds * 1000 + STREAM_GRACE_MS - Date.now()));
  };
  deadline(DICTATION_MAX_SECONDS_CEILING);
  socket.on('message', (data: Buffer, isBinary: boolean) => {
    if (ended) return;
    if (!isBinary) {
      if (data.toString('utf8') !== '{"type":"end"}') return socket.close(1008);
      ended = true;
      if (stt) finish();
      return;
    }
    if (stt) return push(data);
    const part = data.subarray(0, CEILING_BYTES - earlyBytes);
    earlyBytes += part.length;
    if (part.length) early.push(part);
  });
  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    clearTimeout(timer);
    early.length = 0;
    stt?.close();
  });
  void (async () => {
    const opened = await open();
    if (!opened) return fail();
    const session = opened.stt;
    if (socket.readyState !== socket.OPEN) return session.close();
    stt = session;
    room = opened.seconds * DICTATION_BYTES_PER_SECOND;
    deadline(opened.seconds);
    session.onPartial((text) => say({ type: 'partial', text }));
    session.onFinal((text) => {
      // 글을 보내기 전에 인식 자리부터 돌려준다.
      session.close();
      say({ type: 'final', text: text.trim() });
      socket.close(1000);
    });
    session.onError(() => fail());
    say({ type: 'ready' });
    for (const part of early.splice(0)) push(part);
    if (ended) finish();
  })().catch((e) => {
    console.warn('dictation failed', e instanceof Error ? e.name : 'unknown');
    fail();
  });
}

export function registerDictationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const auth = requireAuth(ctx);
  const { dictation } = ctx;
  const limiter = new RateLimiter(DICTATION_LIMITS.perMinute, 60_000, ctx.now);
  const envSeconds = dictationMaxSeconds(process.env);
  const currentSeconds = () => limitNow(ctx.db, 'dictationMaxSeconds', envSeconds);
  const grantedKey = (userId: string) => `dictation:seconds:${userId}`;
  /** 시작할 때 알린 길이. 말하는 동안 한도가 바뀌어도 그 받아쓰기는 이 길이까지다. */
  const startedSeconds = async (userId: string) => Number(await ctx.redis.get(grantedKey(userId))) || currentSeconds();

  app.post('/v1/dictation/session', { preHandler: auth }, async (req): Promise<DictationSession> => {
    const maxSeconds = await currentSeconds();
    const device: DictationSession = { mode: 'device', maxSeconds };
    if (!dictation || limiter.peek(req.auth!.userId) !== null) return device;
    const voice = await dictation.gateway.health().catch(() => null);
    if (!voice || voiceFull(voice, 0)) return device;
    // 소진이면 서버 인식을 쓰지 않는다(명세 21 §3). 서버 인식을 못 쓸 때는 티켓을 쓰지 않는다.
    if (!(await ensureUsage(ctx.db, ctx.redis, req.auth!.userId, new Date(ctx.now())))) return device;
    // 올리기만 시키고 기다리지 않는다. 못 올려도 글을 받을 때 다시 올린다.
    void dictation.gateway.load({ tts: false }).catch(() => {});
    const loading = !voice.loaded;
    await ctx.redis.set(grantedKey(req.auth!.userId), maxSeconds, 'EX', maxSeconds + FINAL_MS / 1000);
    // 지난 게이트웨이는 마지막 60초만 받는다. 지난 앱은 큰 값을 받아도 60초까지만 쓴다.
    return voice.dictationStream ? { mode: 'server', maxSeconds, loading, stream: true } : { mode: 'server', maxSeconds: Math.min(DICTATION_LIMITS.maxSeconds, maxSeconds), loading };
  });

  // websocket 플러그인이 올라온 뒤에 등록돼야 라우트의 websocket 옵션이 먹는다.
  void app.register(async (scope) => {
    scope.get('/v1/dictation/stream', { websocket: true, preHandler: auth }, (socket, req) => {
      const userId = req.auth!.userId;
      const lang = langOf((req.query as { lang?: string }).lang);
      const open = async () => {
        if (!dictation || limiter.hit(userId) !== null || !(await ensureUsage(ctx.db, ctx.redis, userId, new Date(ctx.now())))) return null;
        const seconds = await startedSeconds(userId);
        return { stt: await dictation.stt(`dict:${randomUUID()}`, true).open(lang), seconds };
      };
      pipe(socket, open);
    });
  });

  void app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post('/v1/dictation', { preHandler: auth, bodyLimit: CEILING_BYTES + BODY_SLACK }, async (req, reply) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0 || body.length % 2) return sendError(reply, new ApiError(400, 'bad_request', '소리를 읽지 못했어요.'));
      if (body.length > (await startedSeconds(req.auth!.userId)) * DICTATION_BYTES_PER_SECOND + BODY_SLACK) {
        return sendError(reply, new ApiError(413, 'file_too_large', '소리가 너무 길어요.'));
      }
      if (!dictation) return sendError(reply, unavailable());
      const wait = limiter.hit(req.auth!.userId);
      if (wait !== null) {
        return sendError(reply, new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
      }
      const lang = langOf((req.query as { lang?: string }).lang);
      // 버퍼의 자리가 짝수가 아닐 수 있어 새 배열에 옮긴다.
      const pcm = new Int16Array(body.length / 2);
      new Uint8Array(pcm.buffer).set(body);
      try {
        const text = await transcribe(dictation.stt(`dict:${randomUUID()}`), lang, pcm);
        return { text: text.trim() };
      } catch (e) {
        console.warn('dictation failed', e instanceof Error ? e.name : 'unknown');
        return sendError(reply, unavailable());
      }
    });
  });
}
