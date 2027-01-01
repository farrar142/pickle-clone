// 음성 게이트웨이(mac)의 인식·합성 어댑터(명세 07 §14, `voice-gateway/README.md`). `session` 은 통화 id 다.
import { WebSocket } from 'ws';
import type { SpeechToText, SttSession, TextToSpeech, Voice } from './index.js';

export interface GatewayConfig {
  url: string;
  token: string;
  session: string;
  /** 받아쓰기의 중간 글을 받는다. */
  partial?: boolean;
}

/** 모델이 올라올 때까지. */
const READY_MS = 30_000;
const CHUNK = 16_000;

export class GatewayStt implements SpeechToText {
  constructor(private readonly config: GatewayConfig) {}

  open(lang: string): Promise<SttSession> {
    const { url, token, session, partial } = this.config;
    const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/v1/stt?session=${encodeURIComponent(session)}&lang=${lang}${partial ? '&partial=1' : ''}`, {
      headers: { authorization: `Bearer ${token}` },
      handshakeTimeout: READY_MS,
    });
    const finals: Array<(text: string, noSpeech: boolean) => void> = [];
    const errors: Array<(error: Error) => void> = [];
    const partials: Array<(text: string) => void> = [];
    let closed = false;
    let failure: Error | null = null;
    const fail = (error: Error) => {
      if (closed || failure) return;
      failure = error;
      for (const l of errors) l(error);
    };
    const stt: SttSession = {
      push: (pcm) => {
        for (let at = 0; at < pcm.length && ws.readyState === WebSocket.OPEN; at += CHUNK) {
          const part = pcm.subarray(at, at + CHUNK);
          ws.send(Buffer.from(part.buffer, part.byteOffset, part.byteLength));
        }
      },
      end: () => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'end' }));
        else fail(new Error('stt_closed'));
      },
      onPartial: (listener) => void partials.push(listener),
      onFinal: (listener) => void finals.push(listener),
      onError: (listener) => {
        errors.push(listener);
        if (failure) listener(failure);
      },
      close: () => {
        closed = true;
        ws.close();
      },
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('stt_timeout'));
      }, READY_MS);
      const down = (error: Error) => {
        clearTimeout(timer);
        fail(error);
        reject(error);
      };
      ws.on('error', down);
      ws.on('close', (code) => down(new Error(`stt_closed_${code}`)));
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as { type: string; text?: string; noSpeech?: boolean; code?: string };
        if (msg.type === 'ready') {
          clearTimeout(timer);
          resolve(stt);
        } else if (msg.type === 'partial') for (const l of partials) l(msg.text ?? '');
        else if (msg.type === 'final') for (const l of finals) l(msg.text ?? '', msg.noSpeech === true);
        else if (msg.type === 'error') down(new Error(`stt_${msg.code}`));
      });
    });
  }
}

export class GatewayTts implements TextToSpeech {
  constructor(private readonly config: GatewayConfig) {}

  async voices(): Promise<Voice[]> {
    const res = await fetch(`${this.config.url}/v1/health`, { headers: { authorization: `Bearer ${this.config.token}` }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`tts_${res.status}`);
    const body = (await res.json()) as { voices?: string[] };
    return (body.voices ?? []).map((id) => ({ id, label: id }));
  }

  async *synth(text: string, voice: string | null, signal: AbortSignal): AsyncIterable<Int16Array> {
    const { url, token, session } = this.config;
    const post = (v: string | null) =>
      fetch(`${url}/v1/tts`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ session, text, ...(v ? { voice: v } : {}) }),
        signal,
      });
    try {
      let res = await post(voice);
      // 다른 합성의 목소리 이름은 게이트웨이가 거절한다.
      if (res.status === 400 && voice) res = await post(null);
      if (!res.ok || !res.body) throw new Error(`tts_${res.status}`);
      let odd: number | null = null;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        const bytes: Uint8Array = odd === null ? chunk : Buffer.concat([Uint8Array.of(odd), chunk]);
        const samples = bytes.length >> 1;
        odd = bytes.length % 2 ? bytes[bytes.length - 1]! : null;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (samples) yield Int16Array.from({ length: samples }, (_, i) => view.getInt16(i * 2, true));
      }
    } catch (e) {
      if (!signal.aborted) throw e;
    }
  }
}
