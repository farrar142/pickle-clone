// 음성 게이트웨이의 상태·올리기(규약은 `voice-gateway/README.md`).
import type { VoiceGateway } from './index.js';

export class VoiceGatewayStatusError extends Error {
  constructor(
    path: string,
    readonly status: number,
  ) {
    super(`voice gateway ${path}: ${status}`);
  }
}

export class HttpVoiceGateway implements VoiceGateway {
  constructor(
    private readonly settings: { url: string; token: string },
    private readonly timeoutMs = 3000,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetchImpl(`${this.settings.url}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.settings.token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new VoiceGatewayStatusError(path, res.status);
    return res;
  }

  async health(): Promise<{ loaded: boolean }> {
    const body = (await (await this.request('/v1/health')).json()) as { models?: { stt?: string } };
    return { loaded: body.models?.stt === 'loaded' };
  }

  async load(opts: { tts: boolean }): Promise<void> {
    await this.request('/v1/load', { method: 'POST', body: JSON.stringify({ tts: opts.tts }) });
  }
}
