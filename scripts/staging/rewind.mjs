// 대화 되돌리기: 남는 것·거절(명세 18 §14, 항목 20).

/** 이 항목이 초대 코드로 가입하는 사용자 이름. `client(이름)` 으로 쓴다. */
export const users = ['rewind'];

const check = (ok, what) => {
  if (!ok) throw new Error(what);
};

/** 받는 것: `{ client, api, signal, prefix, run }`. */
export async function rewindCheck({ client, run }) {
  const c = await client('rewind');
  const list = async () => (await c.call('GET', '/v1/messages?limit=100')).messages;
  const mine = async (text) => {
    const found = (await list()).findLast((m) => m.role === 'user' && m.body.text === text);
    check(found, `보낸 말이 목록에 없다: ${text}`);
    return found;
  };
  const refused = (id, status, what) =>
    c.call('POST', `/v1/messages/${id}/rewind`).then(
      () => {
        throw new Error(`${what}: 지워졌다`);
      },
      (e) => check(e.message.includes(`: ${status} `), `${what}: ${e.message}`),
    );

  // 지운 뒤에도 남아야 하는 앞의 말.
  const keep = `안녕 남을 말 ${run}`;
  const kept = c.say(keep);
  await c.next(kept, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle', '앞 말의 답');

  const line = '차 1개 주문해 줘';
  const from = c.say(line);
  const task = await c.created(from, 'task-card', (s) => s.title.includes('차 1개'), '주문 작업');
  const ask = await c.own(from, task.cardId, (p) => p.bundleRef.startsWith('permission-card@'), '허락 카드');
  const target = await mine(line);
  await refused(target.id, 409, '답할 카드가 남은 되돌리기');

  c.answer(ask.state.requestId, ask.state.options.at(-1).id);
  const ended = await c.finished(task.cardId);
  const seen = c.frames.length;
  await c.call('POST', `/v1/messages/${target.id}/rewind`);
  await c.next(seen, (f) => f.type === 'messages.rewound' && f.payload.fromSeq === target.seq, 'messages.rewound');

  const after = await list();
  check(!after.some((m) => m.id === target.id || m.body.cardId === task.cardId), '지운 말이나 작업 카드가 목록에 남았다');
  check(after.some((m) => m.role === 'user' && m.body.text === keep), '앞의 말이 지워졌다');
  // 한 일의 기록은 남는다.
  check((await c.card(task.cardId)).status === ended.status, '지운 구간의 작업 상태가 달라졌다');
  await refused(target.id, 404, '이미 지운 말');
  c.close();
}
