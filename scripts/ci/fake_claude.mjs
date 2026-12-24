#!/usr/bin/env node
// 셀프 서버 확인(self_smoke.sh 의 SELF_BRIDGE=1)용 가짜 `claude`: 구독 없이 worker → 다리 → `claude` 길만 본다.
// stream-json 규약으로 도구 없이 정해 둔 말 한 마디를 답한다.
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const emit = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const event = (e) => emit({ type: 'stream_event', event: e });

async function toolNames() {
  const config = arg('--mcp-config');
  if (!config) return [];
  const { url } = JSON.parse(config).mcpServers.pickle;
  const reply = await (await fetch(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json();
  return reply.result.tools.map((t) => `mcp__pickle__${t.name}`);
}

for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.type === 'control_request') emit({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
  else if (m.type === 'user' && m.shouldQuery === false) emit({ type: 'result', is_error: false, num_turns: 0 });
  else if (m.type === 'user') {
    emit({ type: 'system', subtype: 'init', tools: await toolNames() });
    event({ type: 'message_start', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: arg('--model'), content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '다리를 거친 답이에요.' } });
    event({ type: 'content_block_stop', index: 0 });
    event({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
    event({ type: 'message_stop' });
  }
}
