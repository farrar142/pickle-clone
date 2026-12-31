import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { accountEmail, masker } from './mask.js';
import { TOOL_PREFIX, type BridgeRequest, type Choice } from './request.js';

export interface ClaudeOptions {
  /** 공식 `claude` 실행 파일. */
  bin: string;
  /** 설정이 없는 빈 작업 폴더. */
  cwd: string;
  /** 비우면 요청마다 빈 HOME 을 만들고 지운다 — `claude` 가 남기는 것이 쌓이지 않는다. */
  home?: string | undefined;
  oauthToken?: string | undefined;
  path?: string | undefined;
}

export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly errorType: string,
    message: string,
  ) {
    super(message);
  }
}

const ERROR_TYPES: Record<number, string> = { 400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error' };

/** 오류 글에는 요청 내용이 섞일 수 있어 상태만 옮긴다. */
const upstream = (status: number): UpstreamError => {
  const s = ERROR_TYPES[status] ? status : 500;
  return new UpstreamError(s, ERROR_TYPES[s] ?? 'api_error', s === 429 ? '사용량 한도에 걸렸다' : '모델 호출이 실패했다');
};

/**
 * 명령·파일·설정이 끼어들 길을 모두 닫는 환경. 부모의 환경은 물려주지 않는다.
 * `DISABLE_ATTACHMENTS` 가 없으면 말 속의 `@경로` 가 그 파일을 읽어 붙인다.
 */
function childEnv(o: ClaudeOptions, r: BridgeRequest, home: string): NodeJS.ProcessEnv {
  return {
    PATH: o.path,
    HOME: home,
    ...(o.oauthToken ? { CLAUDE_CODE_OAUTH_TOKEN: o.oauthToken } : {}),
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(r.maxTokens),
    CLAUDE_CODE_MAX_RETRIES: '0',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_THINKING: '1',
    ...(r.thinking ? { CLAUDE_CODE_EXTRA_BODY: JSON.stringify({ thinking: { type: r.thinking } }) } : {}),
    // 없으면 도구 값이 다 만들어진 뒤에 한 번에 온다.
    CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING: '1',
    DISABLE_COMPACT: '1',
    ENABLE_TOOL_SEARCH: 'false',
    MCP_CONNECTION_NONBLOCKING: 'false',
  };
}

export const claudeArgs = (r: BridgeRequest, mcpUrl: string | null): string[] => [
  '-p',
  '--model', r.model,
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--verbose',
  '--include-partial-messages',
  '--tools', '',
  '--strict-mcp-config',
  ...(mcpUrl ? ['--mcp-config', JSON.stringify({ mcpServers: { pickle: { type: 'http', url: mcpUrl } } }), '--allowedTools', 'mcp__pickle'] : []),
  '--setting-sources', '',
  '--disable-slash-commands',
  '--no-session-persistence',
  '--permission-mode', 'dontAsk',
  ...(r.effort ? ['--effort', r.effort] : []),
  ...(r.schema && !r.choice ? ['--json-schema', JSON.stringify(r.schema)] : []),
];

/** `claude` 가 스키마 출력에 쓰는 도구. */
const SCHEMA_TOOL = 'StructuredOutput';

/** 낱말 하나의 답을 스키마의 JSON 글로. 값이 아니면 받은 글 그대로 둔다 — 부른 쪽이 읽지 못한다. */
function chosen({ key, values }: Choice, answer: string): string {
  const word = answer.replace(/^[\s"'`*「」]+|[\s"'`*「」.]+$/g, '');
  const value = values.find((v) => String(v) === word);
  return value === undefined ? answer : JSON.stringify({ [key]: value });
}

/** 스키마 출력의 답을 글 하나짜리 응답의 이벤트로 만든다. */
const schemaAnswer = (message: Json, text: string, usage: Json): Json[] => [
  // 입력의 세 칸과 출력은 같은 근원(`result` 의 누적값)에서 채운다. 사용량 한도가 이 값으로 센다(명세 21 §3).
  { type: 'message_start', message: { ...message, usage: { ...message.usage, input_tokens: usage.input_tokens, cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0, cache_read_input_tokens: usage.cache_read_input_tokens ?? 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
  { type: 'message_stop' },
];

// 밖에서 온 JSON 조각이라 꼴을 좁히지 않는다.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

/**
 * `claude` 를 한 번 띄워 모델 응답 하나의 스트림 이벤트를 넘긴다. `message_stop` 에서 끝내고 프로세스를 죽인다
 * (도구를 부른 응답이어도 그 뒤는 돌지 않는다). 이어 갈 상태는 없다 — 다음 요청이 대화 전체를 다시 싣는다.
 * 스키마 출력은 흘리지 않는다: `result` 까지 기다려 `claude` 가 스키마에 맞춘 값이 있을 때만 답한다.
 */
export function runClaude(o: ClaudeOptions, r: BridgeRequest, mcpUrl: string | null, signal: AbortSignal, onEvent: (event: Json) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const home = o.home ?? mkdtempSync(join(tmpdir(), 'claude-home-'));
    const child = spawn(o.bin, claudeArgs(r, mcpUrl), { cwd: o.cwd, env: childEnv(o, r, home), stdio: ['pipe', 'pipe', 'ignore'], detached: true });
    let done = false;
    let limited = false;
    /** `message_start` 의 message. */
    let started: Json | null = null;
    let sent = 0;
    /** 블록 번호 → 밖으로 내는 번호(생각 블록은 뺀다). */
    const indexes = new Map<number, number>();
    /** 계정 이메일을 지우는 것. 로그인 정보가 없으면 null. */
    let email: ReturnType<typeof masker> | null = null;
    /** 지금 블록의 조각 종류. */
    let deltaKey: { type: string; key: 'text' | 'partial_json' } | null = null;

    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // 이미 끝났다.
      }
    };
    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', onAbort);
      kill();
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => finish(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });

    const write = (m: Json) => child.stdin.write(`${JSON.stringify(m)}\n`);
    /** 지난 대화를 차례로 넣는다. 사용자 말은 받았다는 답을 기다려야 순서가 지켜진다. */
    const feed = () => {
      while (sent < r.history.length) {
        const m = r.history[sent++]!;
        const last = sent === r.history.length;
        write({ type: m.role, message: { role: m.role, content: m.content }, parent_tool_use_id: null, session_id: '', ...(m.role === 'user' && !last ? { shouldQuery: false } : {}) });
        if (m.role === 'user' && !last) return;
      }
      child.stdin.end();
    };

    const forward = (e: Json) => {
      if (e.type === 'ping') return;
      if (e.type === 'message_start') {
        started = e.message as Json;
        const address = accountEmail(home);
        email = address ? masker(address) : null;
      }
      if (r.schema) return;
      if (e.type === 'content_block_start') {
        const block = e.content_block as Json;
        if (block.type === 'thinking' || block.type === 'redacted_thinking') return;
        indexes.set(e.index, indexes.size);
        if (block.type === 'tool_use') {
          const rest = { ...block };
          delete rest.caller;
          return onEvent({ ...e, index: indexes.get(e.index), content_block: { ...rest, name: String(block.name).replace(TOOL_PREFIX, '') } });
        }
      }
      if (e.type === 'content_block_start' || e.type === 'content_block_delta' || e.type === 'content_block_stop') {
        if (!indexes.has(e.index)) return;
        const index = indexes.get(e.index);
        const delta = e.delta as Json | undefined;
        if (email && (delta?.type === 'text_delta' || delta?.type === 'input_json_delta')) {
          const key = delta.type === 'text_delta' ? 'text' : 'partial_json';
          deltaKey = { type: delta.type, key };
          const masked = email.push(delta[key] as string);
          if (masked) onEvent({ ...e, index, delta: { ...delta, [key]: masked } });
          return;
        }
        if (email && deltaKey && e.type === 'content_block_stop') {
          const rest = email.flush();
          if (rest) onEvent({ type: 'content_block_delta', index, delta: { type: deltaKey.type, [deltaKey.key]: rest } });
          deltaKey = null;
        }
        onEvent({ ...e, index });
        return;
      }
      onEvent(e);
      if (e.type === 'message_stop') finish();
    };

    const read = (line: string) => {
      if (done) return;
      const m = JSON.parse(line) as Json;
      if (m.type === 'system' && m.subtype === 'init') {
        // 호출자의 도구 말고 다른 것이 보이면(기본 도구가 안 꺼졌거나 MCP 가 안 붙었으면) 부르기 전에 멈춘다.
        const seen = (m.tools as string[]).slice().sort().join();
        const wanted = r.tools.map((t) => `${TOOL_PREFIX}${t.name}`).concat(r.schema && !r.choice ? [SCHEMA_TOOL] : []);
        if (seen !== wanted.sort().join()) finish(new UpstreamError(500, 'api_error', '도구 구성이 요청과 다르다'));
      } else if (m.type === 'stream_event') forward(m.event as Json);
      else if (m.type === 'rate_limit_event') limited ||= m.rate_limit_info?.status === 'rejected';
      else if (m.type === 'result') {
        if (m.is_error) finish(upstream(limited ? 429 : Number(m.api_error_status) || 500));
        else if (m.num_turns === 0 && sent < r.history.length) feed();
        else if (!started) finish(upstream(500));
        else if (r.schema) {
          const text = r.choice ? (typeof m.result === 'string' ? chosen(r.choice, m.result) : null) : m.structured_output === undefined ? null : JSON.stringify(m.structured_output);
          if (text === null) return finish(upstream(500));
          for (const e of schemaAnswer(started, email ? email.mask(text) : text, m.usage ?? {})) onEvent(e);
          finish();
        }
      }
    };

    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        read(line);
      } catch {
        finish(upstream(500));
      }
    });
    child.stdin.on('error', () => {});
    child.on('error', () => finish(upstream(500)));
    // 출력이 다 읽힌 뒤에 온다.
    child.on('close', () => {
      if (!o.home) rmSync(home, { recursive: true, force: true });
      finish(upstream(limited ? 429 : 500));
    });

    write({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize', systemPrompt: [r.system || 'You are a helpful assistant.', ...(r.choice ? [`설명 없이 ${r.choice.key} 의 값만 ${r.choice.values.join('·')} 가운데 한 낱말로 답한다.`] : r.schema ? [`설명 없이 곧바로 ${SCHEMA_TOOL} 도구로만 답한다.`] : [])] } });
    feed();
  });
}
