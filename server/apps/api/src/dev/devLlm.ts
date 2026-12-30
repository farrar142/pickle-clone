import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { markerOf, reply, taskMarkerOf, type Block, type LlmRequest, type Marker, type RuleContext } from './devLlmRules.js';

/** 가짜 모델 서버가 받는 유일한 키. 실제 자격은 받지 않는다. */
export const DEV_LLM_API_KEY = 'fake-dev-llm-key';

export interface DevLlmOptions extends RuleContext {
  port: number;
  host?: string;
  /** `[느리게]` 가 답을 늦추는 시간. 시험에서 당긴다. */
  slowMs?: number;
  /** `[오래]`·`[단계]` 작업의 도구 호출 하나를 늦추는 시간. 시험에서 당긴다. */
  longStepMs?: number;
}

export type DevLlmEnvResult = { ok: true; options: DevLlmOptions } | { ok: false; reason: string };

/** devLlmMain 이 읽는 env 를 옵션으로 바꾼다. DEV_LLM_ALLOW=1 이 있을 때만 뜬다. */
export function devLlmOptionsFromEnv(env: NodeJS.ProcessEnv): DevLlmEnvResult {
  if (env.DEV_LLM_ALLOW !== '1') return { ok: false, reason: '가짜 모델 서버는 DEV_LLM_ALLOW=1 이 있어야 뜬다(운영에 올리지 않는다)' };
  const trim = (v: string) => v.replace(/\/+$/, '');
  const shopUrl = trim(env.DEV_LLM_SHOP_URL || 'http://127.0.0.1:8091');
  const otherShopUrl = trim(env.DEV_LLM_OTHER_SHOP_URL || shopUrl);
  if (![shopUrl, otherShopUrl].every((u) => /^https?:\/\/[^/\s]+$/.test(u))) return { ok: false, reason: 'DEV_LLM_SHOP_URL·DEV_LLM_OTHER_SHOP_URL 은 http(s)://호스트[:포트] 꼴이어야 한다' };
  return { ok: true, options: { host: env.DEV_LLM_HOST || '127.0.0.1', port: Number(env.DEV_LLM_PORT || 8092), shopUrl, otherShopUrl, ...(env.DEV_LLM_LABEL === '1' && { label: true }) } };
}

const usage = { input_tokens: 1, output_tokens: 1 };

async function readJson(req: IncomingMessage): Promise<LlmRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as LlmRequest;
}

const apiError = (res: ServerResponse, status: number, type: string, message: string) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type, message } }));
};

/** 도구 호출 번호까지 요청에서 정한다: 같은 입력에 같은 답. */
const idsOf = (request: LlmRequest) => {
  const seed = createHash('sha256').update(JSON.stringify(request.messages)).digest('hex').slice(0, 16);
  return { message: `msg_${seed}`, tool: (n: number) => `toolu_${seed}_${n}` };
};

async function answer(res: ServerResponse, request: LlmRequest, blocks: Block[], marker: Marker | null, delayMs: number): Promise<void> {
  const ids = idsOf(request);
  const content = blocks.map((b, n) => (b.type === 'tool_use' ? { ...b, id: ids.tool(n) } : b));
  const stop = content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
  const message = { id: ids.message, type: 'message', role: 'assistant', model: request.model ?? 'dev-llm', usage };
  const slow = () => (delayMs > 0 ? new Promise((resolve) => setTimeout(resolve, delayMs)) : null);

  if (!request.stream) {
    await slow();
    res.writeHead(200, { 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ ...message, content, stop_reason: stop, stop_sequence: null }));
  }

  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  // 끊는 응답은 AI SDK 가 다시 시도한다. 기다림(2초·4초)만 줄이고 시도 수는 그대로 둔다.
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', ...(marker === '끊김' ? { 'retry-after-ms': '1' } : {}) });
  send('message_start', { message: { ...message, content: [], stop_reason: null, stop_sequence: null } });
  if (marker === '끊김') {
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '답을 하다가' } })}\n\n`, () => res.destroy());
    return;
  }
  await slow();
  if (res.destroyed) return;
  content.forEach((b, index) => {
    send('content_block_start', { index, content_block: b.type === 'text' ? { type: 'text', text: '' } : { type: 'tool_use', id: b.id, name: b.name, input: {} } });
    send('content_block_delta', { index, delta: b.type === 'text' ? { type: 'text_delta', text: b.text } : { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    send('content_block_stop', { index });
  });
  send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage });
  send('message_stop', {});
  res.end();
}

/**
 * 실제 모델 없이 피클의 흐름을 시험하는 Anthropic Messages API 흉내(개발·스테이징 전용).
 * 상태는 요청에서만 읽고 서버에 두지 않는다. 받은 내용은 적지 않는다(멈출 때 화면의 경로만 남긴다).
 */
export async function startDevLlm(o: DevLlmOptions) {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages')) return apiError(res, 404, 'not_found_error', 'not found');
    if (req.headers['x-api-key'] !== DEV_LLM_API_KEY) return apiError(res, 401, 'authentication_error', '가짜 모델 서버의 키가 아니다');
    void (async () => {
      const request = await readJson(req);
      const marker = markerOf(request);
      if (marker === '오류') return apiError(res, 500, 'api_error', '일부러 낸 오류');
      if (marker === '크레딧') return apiError(res, 400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.');
      const task = taskMarkerOf(request);
      if (task === '실패') return apiError(res, 400, 'invalid_request_error', '일부러 낸 작업 실패');
      const blocks = reply(request, o);
      const longStep = (task === '오래' || task === '단계') && blocks.some((b) => b.type === 'tool_use');
      await answer(res, request, blocks, marker, marker === '느리게' ? (o.slowMs ?? 20_000) : longStep ? (o.longStepMs ?? 5_000) : 0);
    })().catch((e: unknown) => {
      console.error('[dev-llm]', e instanceof Error ? e.message : e);
      if (res.headersSent) res.destroy();
      else apiError(res, 500, 'api_error', '가짜 모델 서버 오류');
    });
  });
  const host = o.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    /** `ANTHROPIC_BASE_URL` 에 넣는 주소. */
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
