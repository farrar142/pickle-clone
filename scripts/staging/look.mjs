// 피클 모습: 저장 · 다른 기기 · 연락처 · 말로 바꾸기 (명세 19 §9, 항목 23).
const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

/** 이 항목이 초대 코드로 가입하는 사용자 이름. `client(이름)` 으로 쓴다. */
export const users = ['look-a', 'look-b'];

const SHAPE = { kind: 'shape', shape: 'ㅎ', color: 'purple', material: 'knit' };
const same = (a, b) => JSON.stringify(a ?? null, Object.keys(a ?? {}).sort()) === JSON.stringify(b ?? null, Object.keys(b ?? {}).sort());

/** 받는 것: `{ client }`. */
export async function lookCheck({ client }) {
  const [a, b] = await Promise.all(users.map((name) => client(name)));
  const other = await client(users[0], false);
  const mine = async (c) => (await c.call('GET', '/v1/me')).pickle.look ?? null;
  const changed = (c, from, want) => c.next(from, (f) => f.type === 'pickle.look' && same(f.payload.look, want), 'pickle.look');

  // 앞선 실행이 남긴 모습을 되돌리고 시작한다.
  await a.call('PUT', '/v1/pickle/look', { look: null });
  const { contactId } = await a.call('GET', '/v1/contact-id');
  const known = (await b.call('GET', '/v1/contacts')).contacts.find((x) => x.alias === '모습상대');
  const id = known?.id ?? (await b.call('POST', '/v1/contacts', { contactId })).id;
  if (!known) await b.call('PATCH', `/v1/contacts/${id}`, { alias: '모습상대' });
  const seen = async () => (await b.call('GET', '/v1/contacts')).contacts.find((x) => x.id === id)?.look ?? null;

  let from = other.frames.length;
  await a.call('PUT', '/v1/pickle/look', { look: SHAPE });
  await changed(other, from, SHAPE);
  check(same(await mine(other), SHAPE), '다른 기기의 /v1/me 에 저장한 모습이 없다');
  check(same(await seen(), SHAPE), '상대의 연락처에 모습이 없다');

  const blue = { kind: 'plain', color: 'blue' };
  from = other.frames.length;
  a.say('모습 파란 동그라미로 바꿔 줘');
  await changed(other, from, blue);
  check(same(await seen(), blue), '말로 바꾼 모습이 상대의 연락처에 없다');

  from = other.frames.length;
  await a.call('PUT', '/v1/pickle/look', { look: null });
  await changed(other, from, null);
  check((await mine(a)) === null && (await seen()) === null, '되돌린 뒤에도 모습이 남았다');
  return { note: '저장 · 다른 기기 · 연락처 · 말 · 되돌리기' };
}
