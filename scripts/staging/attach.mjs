// 첨부를 올려 말에 붙이고, 답과 보관함을 보고, 지운다. `check.mjs` 가 돌린다(docs/staging.md).
import { readFileSync } from 'node:fs';

const NAMES = ['minutes.pdf', 'notice.docx'];

export async function attachCheck({ client: c }) {
  const ids = [];
  for (const name of NAMES) ids.push((await c.upload(name, readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))).id);
  const from = c.say('이 파일 봐 줘', ids);
  // 스텁 모델은 받은 첨부의 이름을 되돌려 말한다.
  await c.next(
    from,
    (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && NAMES.every((n) => String(f.payload.message.body.text).includes(n)),
    '첨부를 받은 답',
  );
  const kept = async () => (await c.call('GET', '/v1/artifacts?limit=100')).items.map((a) => a.id);
  const before = await kept();
  if (!ids.every((id) => before.includes(id))) throw new Error('보낸 첨부가 보관함에 없다');
  for (const id of ids) await c.call('DELETE', `/v1/artifacts/${id}`);
  const after = await kept();
  if (ids.some((id) => after.includes(id))) throw new Error('지운 첨부가 보관함에 남았다');
}
