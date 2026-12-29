import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, taskSteps, tasks } from '@pickle/db';
import { stepLabel } from '@pickle/computer';
import { withSiteRow } from '../../src/base/siteRow.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const PRODUCT = { label: '상품', value: '차 2개' };
const card = (rows = [PRODUCT]) => ({ emoji: '🛒', title: '차 2개 주문', rows, options: [{ label: '주문하기' }, { label: '그만두기' }] });

/** 사이트를 열고 [then] 도구를 쓴 작업 하나. */
const worked = async (userId: string, url: string, then: string | null) => {
  const [t] = await e.t.db.insert(tasks).values({ userId, title: '일', status: 'succeeded' }).returning({ id: tasks.id });
  const at = new Date();
  const step = (seq: number, tool: string, label: string, input: unknown) => ({ taskId: t!.id, seq, tool, label, input, startedAt: at, endedAt: at });
  await e.t.db.insert(taskSteps).values([step(1, 'browser_open', stepLabel('browser_open', { url }), { url }), ...(then ? [step(2, then, '누름', {})] : [])]);
};

const rowsFor = async (userId: string, o: { said?: string; pageUrl?: string; rows?: Array<{ label: string; value: string }> } = {}) => {
  let messageId: string | null = null;
  if (o.said) {
    const [m] = await e.t.db.insert(messages).values({ userId, seq: 1000, role: 'user', kind: 'text', body: { text: o.said } }).returning({ id: messages.id });
    messageId = m!.id;
  }
  return (await withSiteRow(e.t.db, { userId, messageId, pageUrl: o.pageUrl ?? null, input: card(o.rows) })).rows;
};

describe('허락 카드의 가게 줄(#252)', () => {
  it('지금 연 페이지를 첫 줄로 넣고, 이미 있으면 두 번 넣지 않는다', async () => {
    const userId = await newSettingUser(e);
    const pageUrl = 'https://www.cookie.example.com/cart';
    expect(await rowsFor(userId, { pageUrl })).toEqual([{ label: '사이트', value: 'cookie.example.com' }, PRODUCT]);
    const named = [{ label: '가게', value: '쿠키 가게' }];
    expect(await rowsFor(userId, { pageUrl, rows: named })).toEqual([{ label: '가게', value: '쿠키 가게 (cookie.example.com)' }]);
    const both = [{ label: '가게', value: '쿠키 가게 (cookie.example.com)' }];
    expect(await rowsFor(userId, { pageUrl, rows: both })).toEqual(both);
    // 주소 꼴로 알아보지 못하는 끝(.example)도 모델이 이미 적었으면 다시 붙이지 않는다(#307).
    const odd = [{ label: '가게', value: '쿠키 가게 (cookie.example)' }];
    expect(await rowsFor(userId, { pageUrl: 'https://cookie.example/cart', rows: odd })).toEqual(odd);
    // 부탁에서 짐작한 주소는 모델이 적은 가게 이름에 붙이지 않는다.
    expect(await rowsFor(userId, { said: 'tea.example.com에서 사 줘', rows: named })).toEqual([{ label: '사이트', value: 'tea.example.com' }, ...named].slice(1));
    const addressed = [{ label: '주문할 곳', value: 'cookie.example.com:8091' }];
    expect(await rowsFor(userId, { pageUrl, rows: addressed })).toEqual(addressed);
  });

  it('열지 않고 물으면 부탁에 적힌 주소를 쓴다', async () => {
    const userId = await newSettingUser(e);
    expect((await rowsFor(userId, { said: 'shop.example.com:8091에서 차 2개 주문해 줘' }))[0]).toEqual({ label: '사이트', value: 'shop.example.com' });
  });

  it('주소도 없으면 최근에 누른 작업의 사이트를 「최근 연 사이트」로 적는다(읽기만 한 곳은 아니다)', async () => {
    const userId = await newSettingUser(e);
    await worked(userId, 'https://cookie.example.com/', 'browser_click');
    await worked(userId, 'https://wiki.example.org/tea', null);
    expect((await rowsFor(userId, { said: '차도 2개 주문해 줘' }))[0]).toEqual({ label: '최근 연 사이트', value: 'cookie.example.com' });
  });

  it('알 수 있는 곳이 없으면 그대로 둔다', async () => {
    expect(await rowsFor(await newSettingUser(e), { pageUrl: 'https://search.naver.com/search.naver?query=tea' })).toEqual([PRODUCT]);
  });
});
