#!/usr/bin/env node
// 시험용 가짜 `claude`. stream-json 규약만 흉내 낸다. 행동은 --model 이 고른다.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const model = arg('--model');
const emit = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const event = (e) => emit({ type: 'stream_event', event: e });
const input = [];

async function mcpTools() {
  const config = arg('--mcp-config');
  if (!config) return [];
  const { url } = JSON.parse(config).mcpServers.pickle;
  const call = async (body) => (await fetch(url, { method: 'POST', body: JSON.stringify(body) })).json();
  await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  return (await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools;
}

async function query() {
  const tools = await mcpTools();
  writeFileSync('seen.json', JSON.stringify({ args, env: process.env, input, tools, pid: process.pid }));
  const names = tools.map((t) => `mcp__pickle__${t.name}`);
  const schema = args.includes('--json-schema');
  emit({ type: 'system', subtype: 'init', tools: model === 'fake-leak' ? ['Bash', ...names] : schema ? ['StructuredOutput', ...names] : names });
  if (model === 'fake-429') {
    emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } });
    emit({ type: 'result', is_error: true, api_error_status: 429, num_turns: 1 });
    process.exit(1);
  }
  if (model.startsWith('fake-email')) {
    // 로그인한 계정은 HOME 의 `.claude.json` 에 있다.
    writeFileSync(join(process.env.HOME, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'Owner.Person@example.com' } }));
  }
  event({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 11, output_tokens: 1 } } });
  event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
  event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '음' } });
  event({ type: 'content_block_stop', index: 0 });
  event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
  event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '안녕' } });
  if (schema) {
    // 실제 CLI 처럼 말을 먼저 하고 `StructuredOutput` 도구로 답한 뒤 `result` 에 싣는다.
    event({ type: 'content_block_stop', index: 1 });
    event({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_s', name: 'StructuredOutput', input: {} } });
    event({ type: 'content_block_stop', index: 2 });
    event({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 7 } });
    event({ type: 'message_stop' });
    emit({ type: 'result', is_error: false, num_turns: 2, usage: { input_tokens: 11, output_tokens: 7, cache_creation_input_tokens: 5, cache_read_input_tokens: 3 }, ...(model === 'fake-schema' ? { structured_output: { blocked: 'none' } } : model === 'fake-email-schema' ? { structured_output: { blocked: 'owner.person@example.com' } } : {}) });
    return setInterval(() => {}, 1000);
  }
  if (model.startsWith('fake-word-')) {
    // 스키마 없이 낱말 하나로 답한다. 무엇을 답할지는 모델 이름이 고른다.
    event({ type: 'content_block_stop', index: 1 });
    event({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } });
    event({ type: 'message_stop' });
    emit({ type: 'result', is_error: false, num_turns: 1, usage: { input_tokens: 11, output_tokens: 3 }, result: { 'fake-word-none': ' 「none」.\n', 'fake-word-true': 'true', 'fake-word-json': '{"blocked":"never"}', 'fake-word-prose': '막을 까닭이 없어 none 입니다' }[model] });
    return setInterval(() => {}, 1000);
  }
  if (model === 'fake-hang') return setInterval(() => {}, 1000);
  if (model === 'fake-email') {
    // 조각 경계가 주소 가운데에 온다. 끝의 「own」 은 주소가 아니다.
    for (const text of [' 메일은 owner.per', 'son@exam', 'ple.com 이고 guest@example.com, own']) event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } });
    event({ type: 'content_block_stop', index: 1 });
    event({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_m', name: names[0], input: {} } });
    for (const partial_json of ['{"text":"\\nOwner.Person@', 'example.com 로 보낼게요"}']) event({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json } });
    event({ type: 'content_block_stop', index: 2 });
    event({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 7 } });
    event({ type: 'message_stop' });
    return setInterval(() => {}, 1000);
  }
  event({ type: 'content_block_stop', index: 1 });
  names.forEach((name, i) => {
    event({ type: 'content_block_start', index: i + 2, content_block: { type: 'tool_use', id: `toolu_${i}`, name, input: {}, caller: { type: 'direct' } } });
    event({ type: 'content_block_delta', index: i + 2, delta: { type: 'input_json_delta', partial_json: `{"n":${i}}` } });
    event({ type: 'content_block_stop', index: i + 2 });
  });
  event({ type: 'message_delta', delta: { stop_reason: names.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } });
  event({ type: 'message_stop' });
  // 다리가 죽일 때까지 남는다.
  setInterval(() => {}, 1000);
}

for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  input.push(m);
  if (m.type === 'control_request') emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
  else if (m.type === 'user') {
    if (m.shouldQuery === false) emit({ type: 'result', is_error: false, num_turns: 0 });
    else await query();
  }
}
