import type { FastifyInstance } from 'fastify';
import { LOCALES, type Locale } from '@pickle/protocol';
import { TTS_SAMPLE_RATE, type TextToSpeech } from '@pickle/voice';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { pickleVoices } from './voices.js';

const SAMPLE: Record<Locale, string> = {
  ko: '안녕하세요. 이 목소리로 통화할게요.',
  en: "Hello. This is the voice I'll use on calls.",
  ja: 'こんにちは。この声で通話します。',
  'zh-Hant': '你好，我會用這個聲音通話。',
  tr: 'Merhaba. Aramalarda bu sesi kullanacağım.',
};
const TIMEOUT_MS = 15_000;

/** PCM16 mono 를 WAV 로. */
function wav(chunks: Int16Array[]): Buffer {
  const data = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(TTS_SAMPLE_RATE, 24);
  head.writeUInt32LE(TTS_SAMPLE_RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

async function synth(tts: TextToSpeech, text: string, voice: string): Promise<Buffer> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const chunks: Int16Array[] = [];
  for await (const chunk of tts.synth(text, voice, signal)) chunks.push(chunk);
  // 끊긴 합성은 조용히 끝난다: 잘린 견본을 남기지 않는다.
  if (signal.aborted || chunks.length === 0) throw new Error('합성이 끝나지 않았다');
  return wav(chunks);
}

/** `GET /v1/pickle/voice/{voice}/preview`(명세 18 §7). */
export function registerVoicePreviewRoutes(app: FastifyInstance, ctx: AppContext): void {
  /** 목소리·견본 언어마다 한 번만 합성한다. 목소리가 몇 개뿐이라 비우지 않는다. */
  const made = new Map<string, Promise<Buffer>>();

  app.get<{ Params: { voice: string }; Querystring: { lang?: string } }>('/v1/pickle/voice/:voice/preview', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const lang = req.query.lang;
    if (!(LOCALES as readonly string[]).includes(lang ?? '')) return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    const voice = (await pickleVoices(ctx, req.auth!.userId))?.shown.find((v) => v.id === req.params.voice);
    if (!voice) return sendError(reply, new ApiError(404, 'not_found', '목소리를 확인해 주세요.'));
    // 그 언어를 못 읽는 목소리는 제 언어의 견본을 낸다(id 앞 두 글자).
    const prefix = voice.id.slice(0, 2);
    const spoken: Locale = prefix === 'en' || prefix === 'ja' || prefix === 'tr' ? prefix : prefix === 'zh' ? 'zh-Hant' : 'ko';
    const key = `${voice.id}:${spoken}`;
    let audio = made.get(key);
    if (!audio) {
      audio = synth(ctx.previewTts, SAMPLE[spoken], voice.id);
      made.set(key, audio);
      audio.catch(() => made.delete(key));
    }
    try {
      const body = await audio;
      return reply.type('audio/wav').send(body);
    } catch (e) {
      console.warn(JSON.stringify({ level: 'warn', event: 'voice_preview_failed', voice: voice.id, error: e instanceof Error ? e.name : typeof e }));
      return sendError(reply, new ApiError(502, 'preview_failed', '들려주지 못했어요'));
    }
  });
}
