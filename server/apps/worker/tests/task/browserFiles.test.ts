// 브라우저 파일과 화면(명세 21 §16.18): 허락받은 파일만 올리고, 받은 파일과 확인 화면은 보관함과 채팅에 넣는다.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, messages, permissionRequests, taskSteps } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import { MemoryStore } from '@pickle/storage';
import { noopPush } from '@pickle/core/notify/push.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const computer = new FakeComputer();
const store = new MemoryStore();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const deps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, store, permission: { maxHolding: 100, slots: 101 }, push: noopPush });
const stepsOf = (taskId: string) => e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(taskSteps.seq);

async function archived(userId: string, name: string, text: string) {
  const key = `users/${userId}/${name}`;
  await store.put(key, new TextEncoder().encode(text), 'application/pdf');
  const [row] = await e.t.db.insert(artifacts).values({ userId, name, mime: 'application/pdf', size: text.length, objectKey: key }).returning();
  return row!.id;
}

/** 허락 카드가 뜰 때마다 차례로 답하고 끝까지 간다. */
async function upload(fileId: string, userId: string, answers: ('o1' | 'o2')[], calls = answers.length) {
  const { taskId } = await seedTask(e, userId, [SEARCH]);
  const call = (n: number) => toolReply([{ id: `u${n}`, name: 'browser_upload', input: { ref: 'e1', file: fileId } }]);
  let asked = 0;
  handler = () => (asked < calls ? call(asked++) : textReply('마쳤어요'));
  const c = await collectEvents(e, userId);
  computer.uploaded.length = 0;
  const done = runTask(deps(), taskId);
  const cardsShown = () => c.got.filter((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2').length;
  const requests = [];
  for (const [i, answer] of answers.entries()) {
    await c.until(() => cardsShown() > i);
    const request = (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).find((r) => r.status === 'open')!;
    expect(computer.uploaded).toHaveLength(answers.slice(0, i).filter((a) => a === 'o1').length);
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: answer, answerText: '답', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.id, request.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
    requests.push(request);
  }
  await done;
  return { taskId, requests };
}

describe('보관함 파일 올리기', () => {
  it('어느 사이트에 어떤 파일인지 허락 카드에 보이고, 허락한 파일만 올린다', async () => {
    const userId = await newSettingUser(e);
    const fileId = await archived(userId, '등본.pdf', '등본 내용');
    const { taskId, requests } = await upload(fileId, userId, ['o1']);
    expect(requests[0]!.rows).toEqual([{ label: '사이트', value: 'gov.example' }, { label: '파일', value: '등본.pdf' }]);
    expect(computer.uploaded).toEqual([{ name: '등본.pdf', text: '등본 내용' }]);
    const steps = await stepsOf(taskId);
    expect(steps.map((s) => s.tool)).toEqual(['browser_open', 'browser_upload', 'ask_permission']);
    // 컴퓨터를 쥔 채 기다려 같은 페이지에 올린다.
    expect(computer.opened.filter((id) => id === taskId)).toHaveLength(1);
  });

  it('거절하면 올리지 않고, 허락 하나로는 한 번만 올린다', async () => {
    const userId = await newSettingUser(e);
    const fileId = await archived(userId, '증명.pdf', 'x');
    await upload(fileId, userId, ['o2']);
    expect(computer.uploaded).toEqual([]);

    // 두 번째 올리기는 새 카드를 띄우고, 거절하면 올리지 않는다.
    await upload(fileId, userId, ['o1', 'o2']);
    expect(computer.uploaded).toHaveLength(1);
  });

  it('남의 파일이나 없는 파일은 카드 없이 거절한다', async () => {
    const userId = await newSettingUser(e);
    const other = await archived(await newSettingUser(e), '남의것.pdf', 'x');
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    handler = (p) => (p.json.includes('보관함에 없는 파일') ? textReply('못 올렸어요') : toolReply([{ id: 'u1', name: 'browser_upload', input: { ref: 'e1', file: other } }]));
    computer.uploaded.length = 0;
    await runTask(deps(), taskId);
    expect(computer.uploaded).toEqual([]);
    expect(await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).toEqual([]);
    expect((await stepsOf(taskId)).at(-1)).toMatchObject({ tool: 'browser_upload', label: '파일을 올리지 못했어요' });
  });
});

describe('브라우저에서 받은 파일', () => {
  it('출처와 검사 결과, 바깥 글 표시를 달아 보관함에 넣고 채팅에 보인다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    computer.outcome = (tool, input) => (tool === 'browser_download' ? { ok: true, label: '파일을 내려받았어요', text: '내려받았다', attach: { name: '증명서.pdf', mime: '', data: new TextEncoder().encode('%PDF-1.7 x'), source: 'gov.example' } } : { ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });
    handler = (p) => (p.json.includes('보관함에 「증명서.pdf」') ? textReply('받았어요') : toolReply([{ id: 'd1', name: 'browser_download', input: { ref: 'e1' } }]));
    await runTask(deps(), taskId);
    const [file] = await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
    expect(file).toMatchObject({ name: '증명서.pdf', mime: 'application/pdf', source: 'gov.example', tainted: true });
    const [said] = await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.kind, 'file')));
    expect(said!.body).toMatchObject({ artifactId: file!.id, source: 'gov.example' });
  });
});
