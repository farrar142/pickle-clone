/**
 * 첨부를 모델에 싣기(명세 15 §3.4·§3.5·§4). 모델·풀이기는 가짜고, 모델이 받은 입력과 도구 목록을 본다.
 */
import { and, eq } from 'drizzle-orm';
import { jsonSchema, tool } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { artifacts, automations, contacts, messages, peerErrands, scheduleRuns, tasks, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import type { AgentCall, ModelRouter, UseOptions } from '@pickle/agent';
import { loadConnectSettings } from '@pickle/protocol';
import type { FeatureDeps, WorkerFeature } from '@pickle/core/base/feature.js';
import { FileFaultError, type FileExtractor } from '@pickle/core/base/fileExtractor.js';
import { attachmentSession } from '@pickle/core/chat/attachmentContent.js';
import { readerStub, STUB_READ_MARK } from '@pickle/core/media/providers/readerStub.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { MemoryStore } from '@pickle/storage';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, withoutNow, type Env } from '../helpers.js';

interface Seen {
  /** 모델이 받은 메시지(시스템 프롬프트 제외). */
  json: string;
  files: string[];
  tools: string[];
}

let e: Env;
let seen: Seen[] = [];
let used: Array<UseOptions | undefined> = [];
let images = true;
let reply: (n: number) => unknown = () => textReply('받았어요.');

const main = new MockLanguageModelV4({
  doGenerate: async (o) => {
    const prompt = withoutNow(o.prompt as Array<{ role: string; content: unknown }>).slice(1);
    const parts = prompt.flatMap((m) => (Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : []));
    const nested = parts.flatMap((p) => (p.type === 'tool-result' && (p.output as { type: string }).type === 'content' ? (p.output as { value: Array<Record<string, unknown>> }).value : []));
    seen.push({ json: JSON.stringify(prompt), files: [...parts, ...nested].flatMap((p) => (p.type === 'file' ? [String(p.mediaType)] : [])), tools: (o.tools ?? []).map((t) => t.name) });
    return reply(seen.length) as never;
  },
});
const light = new MockLanguageModelV4({ doGenerate: async () => textReply('새 일') as never });
const router: ModelRouter = {
  model: (role) => (role === 'main' ? main : light),
  use: (_provider, _userId, o) => {
    used.push(o);
    return router;
  },
  seesImages: () => images,
  seesDocuments: () => true,
};

const store = new MemoryStore();
/** 이름이 `15쪽.pdf` 면 15쪽인 PDF 다. */
const extractor: FileExtractor = {
  probe: async (f) => ({ kind: 'pdf', pages: Number(/(\d+)쪽/.exec(f.name)?.[1] ?? 1), encrypted: false }),
  text: async () => ({ text: `뽑은 글 4111 1111 1111 1111 ${'가'.repeat(25_000)}` }),
  list: async () => [],
  entry: async () => new Uint8Array(),
  pages: async (f) => f.bytes,
  image: async (f) => f.bytes,
};

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});
beforeEach(() => {
  seen = [];
  used = [];
  images = true;
  reply = () => textReply('받았어요.');
});

async function newUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
}

let n = 0;
/** 첨부를 붙여 보낸 말. 저장 모양은 API 의 `message.send` 와 같다. */
async function send(userId: string, text: string, names: string[] = []) {
  const files = [];
  for (const name of names) {
    const mime = name.endsWith('.pdf') ? 'application/pdf' : name.endsWith('.zip') ? 'application/zip' : name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.m4a') ? 'audio/mp4' : 'image/jpeg';
    const data = new TextEncoder().encode(name);
    const [a] = await e.t.db.insert(artifacts).values({ userId, name, mime, size: data.byteLength, objectKey: `k${(n += 1)}`, clientId: `up${n}`, tainted: true }).returning();
    await store.put(a!.objectKey, data, mime);
    files.push({ artifactId: a!.id, name, mime, size: data.byteLength });
  }
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text, ...(files.length > 0 ? { attachments: files } : {}) }, tainted: files.length > 0, clientId: `say${(n += 1)}` });
  for (const f of files) await e.t.db.update(artifacts).set({ messageId: message.id }).where(eq(artifacts.id, f.artifactId));
  return { messageId: message.id, ids: files.map((f) => f.artifactId) };
}
const run = (userId: string, messageId: string) => createTurnRunner(router, { files: { store, extractor } })({ db: e.t.db, redis: e.redis }, userId, messageId);
const replyTo = async (userId: string, messageId: string) => (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, `turn:${messageId}`))))[0]!;
const open = (input: unknown) => (at: number) => (at === 1 ? toolReply([{ id: 'a1', name: 'open_attachment', input }]) : textReply('봤어요.'));

describe('첨부를 모델에 싣기', () => {
  it('도구가 가져온 첨부는 같은 결과에 내용까지 실린다', async () => {
    const userId = await newUser();
    const { ids } = await send(userId, '', ['사진.jpg']);
    await run(userId, (await send(userId, '안녕')).messageId);
    const { messageId } = await send(userId, '어제 찍은 영수증 찾아줘');
    const feature: WorkerFeature = {
      name: 'bring',
      chatTools: async () => ({ tools: { bring_it: tool({ inputSchema: jsonSchema({ type: 'object' }) }) }, run: async (calls: AgentCall[]) => calls.map((call) => ({ call, ok: true, text: '가져왔다.', opens: ids })) }),
    };
    seen = [];
    reply = (at) => (at === 1 ? toolReply([{ id: 'p1', name: 'bring_it', input: {} }]) : textReply('봤어요.'));
    await createTurnRunner(router, { files: { store, extractor }, features: { list: [feature], deps: { db: e.t.db, redis: e.redis, now: () => new Date(), router, connect: loadConnectSettings({}) } as unknown as FeatureDeps } })({ db: e.t.db, redis: e.redis }, userId, messageId);
    expect(seen[0]!.files).toEqual([]);
    expect(seen[1]!.files).toEqual(['image/jpeg']);
  });

  it('답하지 않은 말의 첨부가 함께 실리고 다음 차례에는 이름 한 줄만 남는다', async () => {
    const userId = await newUser();
    await send(userId, '', ['영수증.jpg']);
    const { messageId } = await send(userId, '이거 얼마야');
    await run(userId, messageId);
    expect(seen[0]!.files).toEqual(['image/jpeg']);
    expect(used.at(-1)).toEqual({ noOverflow: true });
    expect(seen[0]!.tools).toContain('open_attachment');

    used = [];
    await run(userId, (await send(userId, '고마워 그럼')).messageId);
    expect(seen[1]!.files).toEqual([]);
    expect(seen[1]!.json).toContain('[첨부] 「영수증.jpg」');
    expect(seen[1]!.json).not.toContain('[첨부 내용]');
    expect(used).not.toContainEqual({ noOverflow: true });
  });

  it('한 차례의 총량을 넘으면 사진은 이름만, PDF 는 뽑은 글을 싣는다', async () => {
    const userId = await newUser();
    const { messageId } = await send(userId, '다 봐', [...Array.from({ length: 21 }, (_, i) => `${i}.jpg`), '15쪽.pdf', '15쪽-2.pdf']);
    await run(userId, messageId);
    expect(seen[0]!.files).toEqual([...Array<string>(20).fill('image/jpeg'), 'application/pdf']);
    // 뽑은 글은 바깥 글로 싸고 카드 번호를 가린다. 잘렸으면 다음 위치를 적는다.
    expect(seen[0]!.json).toContain('「뽑은 글');
    expect(seen[0]!.json).not.toContain('4111 1111 1111 1111');
    expect(seen[0]!.json).toContain('offset=20000');
  });

  it('읽기 제공자가 없으면 동영상·음성은 못 읽는다고 알린다', async () => {
    const userId = await newUser();
    await run(userId, (await send(userId, '뭐라고 하는지 알려 줘', ['a.mp4', 'b.m4a'])).messageId);
    expect(seen[0]!.json.match(/지금 서버에서는 동영상·음성 내용을 읽을 수 없어요/g)).toHaveLength(2);
  });

  it('읽기 스텁이면 파일을 읽지 않았다고 서버가 답에 적는다', async () => {
    const userId = await newUser();
    const { messageId } = await send(userId, '받아 적어 줘', ['b.m4a']);
    await createTurnRunner(router, { files: { store, extractor, reader: readerStub() } })({ db: e.t.db, redis: e.redis }, userId, messageId);
    expect(seen[0]!.json).toContain(STUB_READ_MARK);
    expect((await replyTo(userId, messageId)).body).toMatchObject({ text: `받았어요.\n\n${STUB_READ_MARK}` });
  });

  it('읽기 제공자가 읽은 글은 바깥 글로 싣는다', async () => {
    const userId = await newUser();
    const { messageId } = await send(userId, '받아 적어 줘', ['b.m4a']);
    await createTurnRunner(router, { files: { store, extractor, reader: { read: async () => ({ text: '내일 세 시에 만나' }) } } })({ db: e.t.db, redis: e.redis }, userId, messageId);
    expect(seen[0]!.json).toContain('「내일 세 시에 만나');
    expect(await replyTo(userId, messageId)).toMatchObject({ tainted: true, body: { text: '받았어요.' } });
  });

  it('그림을 못 보는 공급자에게는 사진 대신 안내를 싣는다', async () => {
    images = false;
    const userId = await newUser();
    await run(userId, (await send(userId, '뭐야', ['a.jpg'])).messageId);
    expect(seen[0]!.files).toEqual([]);
    expect(seen[0]!.json).toContain('이 모델은 사진을 볼 수 없음');
  });

  it('지난 첨부를 열면 결과에 실리고 답에 바깥 글 표시가 켜진다', async () => {
    const userId = await newUser();
    const first = await send(userId, '', ['메뉴.jpg']);
    await run(userId, first.messageId);
    // 앞 첨부의 표시가 아니라 도구가 켠 표시를 본다.
    await e.t.db.update(messages).set({ tainted: false, outsideAt: null }).where(eq(messages.userId, userId));
    seen = [];
    used = [];
    reply = open({ id: first.ids[0] });
    const { messageId } = await send(userId, '아까 메뉴 다시 봐줘');
    await run(userId, messageId);
    expect(seen[1]!.files).toEqual(['image/jpeg']);
    expect(used.at(-1)).toEqual({ noOverflow: true });
    expect(await replyTo(userId, messageId)).toMatchObject({ tainted: true, body: { text: '봤어요.' } });
  });

  it('총량은 줄인 그림의 크기로 센다: 원본 10MB 사진도 열린다', async () => {
    const userId = await newUser();
    const { ids } = await send(userId, '', ['큰.jpg']);
    const [row] = await e.t.db.update(artifacts).set({ size: 10 * 1024 * 1024 }).where(eq(artifacts.id, ids[0]!)).returning();
    await store.put(row!.objectKey, new Uint8Array(10 * 1024 * 1024), 'image/jpeg');
    const shrunk = { ...extractor, image: async () => new Uint8Array(100) };
    reply = open({ id: ids[0] });
    const { messageId } = await send(userId, '아까 사진 다시 봐');
    await createTurnRunner(router, { files: { store, extractor: shrunk } })({ db: e.t.db, redis: e.redis }, userId, messageId);
    // 답하지 않은 말에 실린 것과 도구로 연 것.
    expect(seen.at(-1)!.files).toEqual(['image/jpeg', 'image/jpeg']);
    expect(seen.at(-1)!.json).not.toContain('용량이 넘어');
  });

  it('이름·함께 보낸 말로 찾고 못 찾으면 보관함을 알린다', async () => {
    const userId = await newUser();
    const first = await send(userId, '제주 숙소 예약증', ['IMG_1.jpg']);
    await run(userId, first.messageId);
    seen = [];
    reply = (at) => (at === 1 ? toolReply([{ id: 'f1', name: 'find_attachments', input: { query: '숙소' } }, { id: 'f2', name: 'find_attachments', input: { query: '항공권' } }]) : textReply('찾았어요.'));
    await run(userId, (await send(userId, '숙소 예약증이랑 항공권 찾아줘')).messageId);
    expect(seen[1]!.json).toContain(first.ids[0]);
    expect(seen[1]!.json).toContain('이름으로는 못 찾았어요');
  });

  it('뽑은 글과 열 수 없는 까닭은 저장해 다시 쓰고, 풀이기가 멈춘 것은 저장하지 않는다', async () => {
    const userId = await newUser();
    const { ids } = await send(userId, '읽어줘', ['긴글.pdf', '깨짐.pdf', '멈춤.pdf', '묶음.pdf']);
    const calls: string[] = [];
    const reading: FileExtractor = {
      ...extractor,
      probe: async (f) => {
        calls.push(`probe ${f.name}`);
        if (f.name.startsWith('깨짐')) throw new FileFaultError('broken');
        if (f.name.startsWith('멈춤')) throw new Error('timeout');
        return { kind: f.name.startsWith('묶음') || f.name === 'in.zip' ? 'zip' : 'text', encrypted: false };
      },
      text: async () => {
        calls.push('text');
        return { text: `합계 12,000원 4111 1111 1111 1111 ${'가'.repeat(30_000)}` };
      },
      list: async () => [{ n: 1, name: 'in.zip', size: 5 }],
      entry: async () => new Uint8Array(5),
    };
    const session = async () => (await attachmentSession({ db: e.t.db, store, extractor: reading }, userId, { images: true, documents: true }))!;
    const openOne = async (id: string, more: object = {}) => (await (await session()).run({ id: 'c', name: 'open_attachment', input: { id, ...more } })).text;

    const first = await openOne(ids[0]!);
    // 가려도 금액은 남는다.
    expect(first).toContain('12,000원');
    expect(first).not.toContain('4111 1111 1111 1111');
    expect(first).toContain('offset=20000');
    expect(await openOne(ids[0]!, { offset: 20_000 })).toContain('가가가');
    expect(await openOne(ids[1]!)).toContain('파일이 손상돼 열 수 없어요');
    expect(await openOne(ids[1]!)).toContain('파일이 손상돼 열 수 없어요');
    expect(await openOne(ids[2]!)).toContain('지금은 파일을 열 수 없어요');
    await openOne(ids[2]!);
    expect(calls).toEqual(['probe 긴글.pdf', 'text', 'probe 깨짐.pdf', 'probe 멈춤.pdf', 'probe 멈춤.pdf']);
    expect(await openOne(ids[3]!, { file: 1 })).toContain('zip 안의 zip 은 열지 않는다');
    // 암호가 걸린 zip 은 암호를 받아도 열지 못한다. 암호를 다시 확인하라고 하지 않는다.
    const locked = await send(userId, '비번은 1234야, 열어 줘', ['잠긴.zip']);
    reading.probe = async () => ({ kind: 'zip', encrypted: true });
    expect(await openOne(locked.ids[0]!)).toContain('암호가 걸린 zip 은 열지 못해요');

    const [row] = await e.t.db.select().from(artifacts).where(eq(artifacts.id, ids[0]!));
    expect(row!.extractedBytes).toBe((await store.get(row!.extractedKey!))!.byteLength);
  });

  it('지운 첨부는 찾기에서 빠지고 열면 지운 파일이라고 알린다', async () => {
    const userId = await newUser();
    const first = await send(userId, '제주 숙소 예약증', ['IMG_2.jpg']);
    await run(userId, first.messageId);
    await e.t.db.update(artifacts).set({ deletedAt: new Date() }).where(eq(artifacts.id, first.ids[0]!));
    seen = [];
    reply = (at) => (at === 1 ? toolReply([{ id: 'f1', name: 'find_attachments', input: { query: '숙소' } }, { id: 'o1', name: 'open_attachment', input: { id: first.ids[0] } }]) : textReply('지웠네요.'));
    await run(userId, (await send(userId, '숙소 예약증 다시 봐줘')).messageId);
    expect(seen[1]!.json).toContain('이름으로는 못 찾았어요');
    expect(seen[1]!.json).toContain('지운 파일이에요');
    expect(seen[1]!.files).toEqual([]);
  });

  it('올린 첨부가 없는 사람에게는 도구를 주지 않는다', async () => {
    const userId = await newUser();
    await run(userId, (await send(userId, '안녕 반가워 오늘')).messageId);
    expect(seen[0]!.tools).not.toContain('open_attachment');
  });
});

describe('작업의 첨부 도구', () => {
  const task = (taskId: string) => runTask({ db: e.t.db, redis: e.redis, router, computer: new FakeComputer(), store, extractor, permission: { holdSeconds: 0 } }, taskId);
  const seeded = async (userId: string, id: string) => (await seedTask(e, userId, [{ id: 'a1', name: 'open_attachment', input: { id } }])).taskId;

  it('사용자가 시작한 작업은 첨부를 열고 바깥 글을 읽었다고 적는다', async () => {
    const userId = await newUser();
    const { ids } = await send(userId, '이 메뉴로 주문해', ['메뉴.jpg']);
    const taskId = await seeded(userId, ids[0]!);
    reply = () => textReply('끝냈어요.');
    await task(taskId);
    expect(seen[0]!.files).toEqual(['image/jpeg']);
    expect(used.at(-1)).toEqual({ noOverflow: true });
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ tainted: true, status: 'succeeded' });
  });

  it('부탁 작업과 바깥 신호가 띄운 작업에는 도구를 주지 않는다', async () => {
    const [userId, friend] = [await newUser(), await newUser()];
    await send(userId, '', ['비밀.jpg']);
    await e.t.db.insert(contacts).values([{ userId, peerUserId: friend, alias: '민수' }, { userId: friend, peerUserId: userId, alias: '지은' }]);
    const [errand] = await e.t.db.insert(peerErrands).values({ requesterId: friend, responderId: userId, quote: '물어봐', state: 'active', turnUserId: userId }).returning();
    const peer = (await seedTask(e, userId)).taskId;
    const [row] = await e.t.db.select().from(tasks).where(eq(tasks.id, peer));
    await e.t.db.update(tasks).set({ peerErrandId: errand!.id, handoff: { ...(row!.handoff as object), peer: true } }).where(eq(tasks.id, peer));
    const outside = (await seedTask(e, userId)).taskId;
    const [a] = await e.t.db.insert(automations).values({ userId, title: '메일', instruction: '해 줘', trigger: { type: 'mail', from: [] }, action: 'task', options: {} }).returning();
    const [r] = await e.t.db.insert(scheduleRuns).values({ automationId: a!.id, slot: new Date(), status: 'running' }).returning();
    await e.t.db.update(tasks).set({ scheduleRunId: r!.id }).where(eq(tasks.id, outside));
    reply = () => textReply('끝냈어요.');
    for (const taskId of [peer, outside]) {
      seen = [];
      await task(taskId);
      expect(seen[0]!.tools).not.toContain('open_attachment');
    }
  });
});
