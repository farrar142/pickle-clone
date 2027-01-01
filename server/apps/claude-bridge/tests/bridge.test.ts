import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startToolServer, type ToolServer } from '../src/mcp.js';
import { createBridge, type BridgeOptions } from '../src/server.js';

const TOKEN = 'bridge-token-for-tests';
let dir: string;
let toolServer: ToolServer;
let logs: string[];
const closers: Array<() => void> = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bridge-test-'));
  toolServer = await startToolServer();
  logs = [];
});
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await toolServer.close();
  rmSync(dir, { recursive: true, force: true });
});

async function start(extra: Partial<BridgeOptions> = {}) {
  const server = createBridge({
    token: TOKEN,
    toolServer,
    claude: { bin: fileURLToPath(new URL('./fakeClaude.mjs', import.meta.url)), cwd: dir, home: dir, oauthToken: 'fake-oauth', path: process.env.PATH },
    log: (l) => logs.push(l),
    ...extra,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (body: object, init: RequestInit = {}) =>
    fetch(`${url}/v1/messages`, { method: 'POST', headers: { 'x-api-key': TOKEN }, body: JSON.stringify(body), ...init });
}

const seen = () => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8'));
const tool = (name: string) => ({ name, description: `${name} 설명`, input_schema: { type: 'object', properties: { n: { type: 'number' } } } });
const ask = (model: string, extra: object = {}) => ({ model, max_tokens: 100, messages: [{ role: 'user', content: '비밀스러운 말' }], ...extra });
const events = (sse: string) => sse.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));

const format = { type: 'json_schema', schema: { type: 'object', properties: { blocked: { type: 'string', enum: ['never', 'none'] } }, required: ['blocked'], additionalProperties: false } };

describe('claude-bridge', () => {
  it('호출자의 도구 호출을 실행하지 않고 tool_use 로 돌려준다(여럿 동시)', async () => {
    const post = await start();
    const res = await post(ask('fake-ok', { tools: [tool('search'), tool('read_page')] }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stop_reason).toBe('tool_use');
    expect(body.content).toEqual([
      { type: 'text', text: '안녕' },
      { type: 'tool_use', id: 'toolu_0', name: 'search', input: { n: 0 } },
      { type: 'tool_use', id: 'toolu_1', name: 'read_page', input: { n: 1 } },
    ]);
    expect(body.usage).toEqual({ input_tokens: 11, output_tokens: 7 });
    expect(seen().tools.map((t: { inputSchema: object }) => t.inputSchema)).toEqual([tool('a').input_schema, tool('b').input_schema]);
  });

  it('생각을 끄라는 요청은 그 값을 넘기고, 도구를 흘릴 때는 값을 조각으로 받는다', async () => {
    const post = await start();
    for (const type of ['disabled', 'between_tools']) {
      await post(ask('fake-ok', { thinking: { type }, tools: [tool('say')], stream: true })).then((r) => r.text());
      expect(JSON.parse(seen().env.CLAUDE_CODE_EXTRA_BODY)).toEqual({ thinking: { type } });
      expect(seen().env.CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING).toBe('1');
    }
    await post(ask('fake-ok'));
    expect(seen().env).not.toHaveProperty('CLAUDE_CODE_EXTRA_BODY');
  });

  it.each([
    ['fake-word-none', 'string', '{"blocked":"none"}'],
    ['fake-word-true', 'boolean', '{"blocked":true}'],
    ['fake-word-json', 'string', '{"blocked":"never"}'],
    ['fake-word-prose', 'string', '막을 까닭이 없어 none 입니다'],
  ])('생각 없이 값 하나를 고르는 스키마는 낱말로 받는다: %s', async (model, type, text) => {
    const post = await start();
    const blocked = type === 'boolean' ? { type } : { type, enum: ['never', 'none'] };
    const format = { type: 'json_schema', schema: { type: 'object', properties: { blocked }, required: ['blocked'], additionalProperties: false } };
      const body = await (await post(ask(model, { system: '검사한다', thinking: { type: 'disabled' }, output_config: { format } }))).json();
    expect(body.content).toEqual([{ type: 'text', text }]);
    expect(body.stop_reason).toBe('end_turn');
    expect(seen().args).not.toContain('--json-schema');
    expect(seen().input[0].request.systemPrompt[1]).toContain('한 낱말');
  });

  it('스트리밍은 Messages API 이벤트를 그대로 흘리고 생각 블록은 뺀다', async () => {
    const post = await start();
    const res = await post(ask('fake-ok', { stream: true }));
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const out = events(await res.text());
    expect(out.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    expect(out[1]).toMatchObject({ index: 0, content_block: { type: 'text' } });
  });

  it('다음 요청은 대화 전체(tool_use·tool_result 포함)를 차례대로 다시 싣는다', async () => {
    const post = await start();
    const messages = [
      { role: 'user', content: '날씨' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_0', name: 'search', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_0', content: '맑음' }] },
      { role: 'user', content: '/cost' },
    ];
    expect((await post(ask('fake-ok', { system: '너는 피클', messages, tools: [tool('search')] }))).status).toBe(200);
    const { input } = seen();
    expect(input[0].request).toEqual({ subtype: 'initialize', systemPrompt: ['너는 피클'] });
    expect(input.slice(1).map((m: { type: string; shouldQuery?: boolean }) => [m.type, m.shouldQuery ?? true])).toEqual([['user', false], ['assistant', true], ['user', false], ['user', true]]);
    expect(input[2].message.content[0].name).toBe('mcp__pickle__search');
    // `/` 로 시작하는 말은 명령이 아니라 말이다.
    expect(input[4].message.content).toEqual([{ type: 'text', text: ' /cost' }]);
  });

  // 모델에게 가는 요청은 인자·환경이 정한다. 바꾸면 그 요청을 다시 확인한다.
  it('정한 인자·환경으로만 부른다: 도구·설정·세션 저장을 끄고, 다리 토큰과 부모 환경을 넘기지 않는다', async () => {
    const post = await start();
    await post(ask('fake-ok'));
    const { args, env } = seen();
    // macOS 가 자식 프로세스에 스스로 넣는 값이다.
    delete env.__CF_USER_TEXT_ENCODING;
    expect(args).toEqual([
      '-p', '--model', 'fake-ok', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--permission-mode', 'dontAsk',
    ]);
    expect(env).toEqual({
      PATH: process.env.PATH,
      HOME: dir,
      CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '100',
      CLAUDE_CODE_MAX_RETRIES: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_THINKING: '1',
      CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING: '1',
      DISABLE_COMPACT: '1',
      ENABLE_TOOL_SEARCH: 'false',
      MCP_CONNECTION_NONBLOCKING: 'false',
    });
  });

  it('로그인한 계정의 이메일은 글·도구 값·구조화 출력 어디로도 내보내지 않는다', async () => {
    const post = await start();
    for (const stream of [false, true]) {
      const res = await post(ask('fake-email', { tools: [tool('say')], stream }));
      const body = await res.text();
      expect(body.toLowerCase()).not.toContain('owner.person');
      if (stream) {
        const out = events(body);
        const joined = (type: string, key: string) => out.filter((e) => e.delta?.type === type).map((e) => e.delta[key]).join('');
        expect(joined('text_delta', 'text')).toBe('안녕 메일은 [이메일] 이고 guest@example.com, own');
        expect(JSON.parse(joined('input_json_delta', 'partial_json'))).toEqual({ text: '\n[이메일] 로 보낼게요' });
      } else {
        expect(JSON.parse(body).content).toEqual([
          { type: 'text', text: '안녕 메일은 [이메일] 이고 guest@example.com, own' },
          { type: 'tool_use', id: 'toolu_m', name: 'say', input: { text: '\n[이메일] 로 보낼게요' } },
        ]);
      }
      const schema = await post(ask('fake-email-schema', { output_config: { format }, stream }));
      expect((await schema.text()).toLowerCase()).not.toContain('owner.person');
    }
  });

  it('HOME 을 주지 않으면 요청마다 만들고 지운다', async () => {
    const post = await start({ claude: { bin: fileURLToPath(new URL('./fakeClaude.mjs', import.meta.url)), cwd: dir, path: process.env.PATH } });
    await post(ask('fake-ok'));
    const { env } = seen();
    expect(env.HOME).toContain('claude-home-');
    // 지우기는 프로세스의 출력이 닫힌 뒤다.
    while (existsSync(env.HOME)) await new Promise(setImmediate);
  });

  it('호출자의 것이 아닌 도구가 보이면 부르지 않고 실패한다', async () => {
    const post = await start();
    expect((await post(ask('fake-leak'))).status).toBe(500);
  });

  it('구조화 출력은 `claude` 의 스키마 출력으로 넘기고, 답은 JSON 글 하나로 돌려준다', async () => {
    const post = await start();
    for (const stream of [false, true]) {
      const res = await post(ask('fake-schema', { output_config: { format }, stream }));
      expect(res.status).toBe(200);
      const { args } = seen();
      expect(JSON.parse(args[args.indexOf('--json-schema') + 1])).toEqual(format.schema);
      if (stream) {
        const out = events(await res.text());
        expect(out.map((e) => e.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
        expect(out[2].delta).toEqual({ type: 'text_delta', text: '{"blocked":"none"}' });
        expect(out[4].delta.stop_reason).toBe('end_turn');
      } else {
        expect(await res.json()).toMatchObject({ content: [{ type: 'text', text: '{"blocked":"none"}' }], stop_reason: 'end_turn', usage: { input_tokens: 11, output_tokens: 7, cache_creation_input_tokens: 5, cache_read_input_tokens: 3 } });
      }
    }
  });

  it('스키마에 맞는 답이 없으면 글을 돌려주지 않고 실패한다', async () => {
    const post = await start();
    for (const stream of [false, true]) expect((await post(ask('fake-schema-missing', { output_config: { format }, stream }))).status).toBe(500);
  });

  it('스키마와 도구를 함께 주거나 모르는 출력 형식이면 400', async () => {
    const post = await start();
    expect((await post(ask('fake-schema', { output_config: { format }, tools: [tool('search')] }))).status).toBe(400);
    expect((await post(ask('fake-schema', { output_config: { format: { type: 'xml' } } }))).status).toBe(400);
  });

  it('사용량 한도는 429 이고, 로그에 말·도구 값·토큰이 없다', async () => {
    const post = await start();
    const res = await post(ask('fake-429', { stream: true }));
    expect(res.status).toBe(429);
    expect((await res.json()).error.type).toBe('rate_limit_error');
    await post(ask('fake-ok', { tools: [tool('search')] }));
    expect(logs).toHaveLength(2);
    expect(logs.join()).not.toMatch(/비밀스러운|설명|안녕|fake-oauth|bridge-token/);
  });

  it('토큰이 틀리면 401, 지원하지 않는 요청은 400', async () => {
    const post = await start();
    expect((await post(ask('fake-ok'), { headers: { 'x-api-key': 'wrong' } })).status).toBe(401);
    expect((await post(ask('fake-ok', { tools: [{ type: 'web_search_20250305', name: 'web_search' }] }))).status).toBe(400);
    expect((await post(ask('fake-ok', { tool_choice: { type: 'any' } }))).status).toBe(400);
  });

  it('요청이 끊기면 프로세스가 죽고, 그동안 상한을 넘는 요청은 429', async () => {
    let ended!: () => void;
    const cancelled = new Promise<void>((r) => (ended = r));
    const post = await start({ maxConcurrent: 1, maxQueued: 0, log: (l) => JSON.parse(l).status === 499 && ended() });
    const abort = new AbortController();
    const res = await post(ask('fake-hang', { stream: true }), { signal: abort.signal });
    await res.body!.getReader().read();
    const { pid } = seen();
    expect((await post(ask('fake-ok'))).status).toBe(429);
    abort.abort();
    await cancelled;
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    while (alive()) await new Promise(setImmediate);
    expect((await post(ask('fake-ok'))).status).toBe(200);
  });
});
