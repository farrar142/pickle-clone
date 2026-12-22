/** Anthropic Messages API 의 스트림 응답을 흉내 낸다. */
export type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown } | { type: 'thinking'; thinking: string; signature: string };

export function sseEvents(content: Block[], stopReason = 'end_turn'): Array<Record<string, unknown>> {
  const blocks = content.flatMap((b, index) => {
    const start = b.type === 'text' ? { type: 'text', text: '' } : b.type === 'thinking' ? { type: 'thinking', thinking: '' } : { type: 'tool_use', id: b.id, name: b.name, input: {} };
    const deltas =
      b.type === 'text'
        ? [{ type: 'text_delta', text: b.text }]
        : b.type === 'thinking'
          ? [{ type: 'thinking_delta', thinking: b.thinking }, { type: 'signature_delta', signature: b.signature }]
          : [{ type: 'input_json_delta', partial_json: JSON.stringify(b.input) }];
    return [{ type: 'content_block_start', index, content_block: start }, ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }];
  });
  return [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    ...blocks,
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
}

/** `hang` 이면 주어진 조각만 보내고 닫지 않는다(요청이 끊기면 스트림도 끊긴다). */
export function sseResponse(events: Array<Record<string, unknown>>, opts: { hang?: boolean; signal?: AbortSignal | null | undefined; requestId?: string } = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`));
      if (!opts.hang) return controller.close();
      opts.signal?.addEventListener('abort', () => controller.error(opts.signal!.reason), { once: true });
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', ...(opts.requestId ? { 'request-id': opts.requestId } : {}) } });
}

export const sseText = (text: string): Response => sseResponse(sseEvents([{ type: 'text', text }]));
