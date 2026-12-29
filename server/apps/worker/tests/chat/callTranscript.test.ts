/** 통화의 말은 이력에만 남고 친 말의 차례를 건드리지 않는다(명세 07 §6·§7). */
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { TRANSCRIPT_MARK } from '@pickle/protocol';
import { withSiteRow } from '../../src/base/siteRow.js';
import { answeringView, createTurnRunner, historyOf } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const scripted = scriptedRouter(() => textReply('친 말의 답'));
const run = createTurnRunner(scripted.router);

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(() => e.close());

async function talker() {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  let n = 0;
  const post = async (role: 'user' | 'pickle', body: Record<string, unknown>, clientId: string) => (await postMessage(e.t.db, e.redis, { userId, role, kind: 'text', body, clientId })).message.id;
  const typed = (text: string) => post('user', { text }, `say${(n += 1)}`);
  const spoken = (text: string, reply?: string) => {
    const at = (n += 1);
    const voice = { callId: 'c' };
    return post('user', { text, voice }, `call:c:${at}`).then(async (id) => {
      if (reply) await post('pickle', { text: reply, voice }, `call:c:${at}:reply`);
      return id;
    });
  };
  const row = async (id: string) => (await e.t.db.select().from(messages).where(eq(messages.id, id)))[0]!;
  return { userId, typed, spoken, row };
}

describe('통화의 말과 채팅 차례', () => {
  it('친 말 뒤에 통화의 말이 와도 친 말의 답이 사라지지 않는다', async () => {
    const u = await talker();
    const id = await u.typed('내일 뭐 하지');
    await u.spoken('여보세요', '네, 들려요');
    await run({ db: e.t.db, redis: e.redis }, u.userId, id);
    const replies = await e.t.db.select().from(messages).where(and(eq(messages.userId, u.userId), eq(messages.clientId, `turn:${id}`))).orderBy(asc(messages.seq));
    expect(replies.map((r) => (r.body as { text: string }).text)).toEqual(['친 말의 답']);
  });

  it('답 안 한 통화의 말은 친 「응」에 합치지 않고, 이력에는 사용자 말에만 표시를 붙여 남긴다', async () => {
    const u = await talker();
    await u.spoken('차 주문해 줘', '채팅에 적어 주세요');
    await u.spoken('아니 됐어');
    const id = await u.typed('응');
    const view = await answeringView(e.t.db, await u.row(id));
    expect(view.pending.map((r) => r.id)).toEqual([id]);
    expect((await historyOf({ db: e.t.db }, view.rows)).map((h) => h.text)).toEqual([`${TRANSCRIPT_MARK} 차 주문해 줘`, '채팅에 적어 주세요', `${TRANSCRIPT_MARK} 아니 됐어`, '응']);
  });

  it('통화의 말의 답할 말은 그 말 하나다', async () => {
    const u = await talker();
    await u.typed('답 못 받은 말');
    const id = await u.spoken('지금 말');
    expect((await answeringView(e.t.db, await u.row(id))).pending.map((r) => r.id)).toEqual([id]);
  });

  it('허락 카드의 가게는 통화의 말에서 뽑지 않는다', async () => {
    const u = await talker();
    const messageId = await u.spoken('shop.example.com에서 차 주문해 줘');
    const input = { emoji: '🛒', title: '차 주문', rows: [{ label: '상품', value: '차' }], options: [{ label: '주문하기' }, { label: '그만두기' }] };
    expect((await withSiteRow(e.t.db, { userId: u.userId, messageId, pageUrl: null, input })).rows).toEqual(input.rows);
  });
});
