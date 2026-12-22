// 로컬 시험용 가짜 Anthropic 서버. 마지막 사용자 말을 마크다운 답에 섞어 돌려준다.
//   ANTHROPIC_API_KEY=x ANTHROPIC_BASE_URL=http://127.0.0.1:8099/v1 pnpm --filter @pickle/worker start
import { createServer } from 'node:http';

const port = Number(process.env.FAKE_ANTHROPIC_PORT ?? 8099);

createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let last = '';
    try {
      const msgs = JSON.parse(body).messages ?? [];
      const content = msgs.at(-1)?.content;
      last = typeof content === 'string' ? content : (content ?? []).map((p) => p.text ?? '').join('');
    } catch {
      // 본문이 없으면 빈 말로 본다.
    }
    const text = `**${last.slice(0, 40)}** 라고 하셨네요.\n\n- 첫째 항목\n- 둘째 항목 \`코드\`\n\n[링크](https://example.com)`;
    res.setHeader('content-type', 'text/event-stream');
    const send = (data) => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    send({ type: 'message_start', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'fake', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
    send({ type: 'content_block_stop', index: 0 });
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
    send({ type: 'message_stop' });
    res.end();
  });
}).listen(port, '127.0.0.1', () => console.log(`가짜 Anthropic http://127.0.0.1:${port}/v1`));
