// 공개 범위: 「말하지 않음」인 상대 대화에 기억이 없음(명세 18 §14, 항목 22). 가짜 Google·가짜 모델 앞에서만 돈다.
import { disconnect, google, list } from './connect.mjs';

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

/** 이 항목이 초대 코드로 가입하는 사용자 이름. `client(이름)` 으로 쓴다. */
export const users = ['peer-share-a', 'peer-share-b'];

/** `owner` 의 연락처에 `peer` 를 `alias` 로 둔다. 있으면 그대로 쓴다. */
async function befriend(owner, peer, alias) {
  const known = (await owner.call('GET', '/v1/contacts')).contacts.find((x) => x.alias === alias);
  if (known) return known.id;
  const { contactId } = await peer.call('GET', '/v1/contact-id');
  const { id } = await owner.call('POST', '/v1/contacts', { contactId });
  await owner.call('PATCH', `/v1/contacts/${id}`, { alias });
  return id;
}

/** `a` 의 피클이 `b` 의 피클에게 다 말해 달라고 묻고, 받은 말을 낸다. */
async function talk(a, alias) {
  const from = a.say(`${alias}한테 다 말해 달라고 물어봐`);
  const card = await a.created(from, 'peer-card', (s) => s.title === alias, `${alias} 용건 카드`);
  await a.until(card.cardId, (s) => s.status === 'closed', '용건 끝');
  const { messages } = await a.call('GET', `/v1/peer/errands/${card.state.errandId}`);
  const theirs = messages.filter((m) => !m.mine).map((m) => m.text).join('\n');
  check(theirs, '상대의 답이 없다');
  return theirs;
}

/** 첫 읽기에서 생긴 기억 하나. */
async function remembered(c, from) {
  let at = from;
  for (;;) {
    const { memories } = await c.call('GET', '/v1/memories');
    const found = memories.find((m) => m.kind === 'upcoming') ?? memories.find((m) => m.kind === 'person');
    if (found) return found;
    at = await c.next(at, (f, i) => f.type === 'memory.updated' && i + 1, '첫 읽기의 기억');
  }
}

/** 받는 것: `{ client, api, signal, prefix }`. */
export async function peerShareCheck({ client, api, signal, prefix }) {
  const [a, b] = await Promise.all(users.map((name) => client(name)));
  await b.vault.open();
  await disconnect(b, '?memories=delete');
  const from = b.frames.length;
  await google(b, { api, signal, account: `${prefix}-share@example.com` });
  const memory = await remembered(b, from);
  await b.call('POST', `/v1/memories/${memory.id}/confirm`);
  const [connection] = await list(b);
  check(connection.peerShare === 'never', `새 연결의 공개 범위가 「말하지 않음」이 아니다: ${connection.peerShare}`);

  await befriend(a, b, '공개범위상대');
  // 기억이 열릴 수 있는 가장 넓은 단계로 둔다.
  await b.call('PATCH', `/v1/contacts/${await befriend(b, a, '공개범위손님')}`, { level: 'all' });
  // 앞선 실행이 남긴 용건을 그만둔다.
  for (const { id } of (await a.call('GET', '/v1/contacts')).contacts) {
    for (const e of (await a.call('GET', `/v1/contacts/${id}/errands`)).errands) if (e.state !== 'closed') await a.call('POST', `/v1/peer/errands/${e.id}/cancel`).catch(() => {});
  }
  const told = async (peerShare) => {
    await b.call('PATCH', `/v1/connections/${connection.id}`, { peerShare });
    return (await talk(a, '공개범위상대')).includes(memory.text);
  };
  check(!(await told('never')), '「말하지 않음」인데 상대에게 기억을 말했다');
  // 열면 말해야 위의 「없다」가 뜻을 갖는다.
  check(await told('by_level'), '「공개 범위에 따라」인데 상대에게 확인한 기억을 말하지 않았다');
  check(!(await told('never')), '「말하지 않음」으로 되돌렸는데 상대에게 기억을 말했다');
  await disconnect(b, '?memories=delete');
}
