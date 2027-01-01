/** 그림 만들기(명세 18 §4): 제공자가 없으면 도구가 없고, 스텁이면 시험용 표시가 붙는다. */
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, messages, users } from '@pickle/db';
import { loadChatTools, loadTaskTools, type Features } from '@pickle/core/base/feature.js';
import { imageFeatureOf, NO_IMAGE_GUIDE } from '@pickle/core/media/imageTools.js';
import { STUB_IMAGE_MARK } from '@pickle/core/media/providers/imageStub.js';
import { postMessage } from '@pickle/events';
import { MemoryStore } from '@pickle/storage';
import { seedTask } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const store = new MemoryStore();
const features = (env: NodeJS.ProcessEnv): Features => ({ list: [imageFeatureOf(env)], deps: { db: e.t.db, redis: e.redis, store } as never });
const chat = { userId: 'u', messageId: 'm', userText: '그림 그려 줘' };

describe('그림 만들기', () => {
  it('제공자가 없으면 도구가 없고 못 만든다고 알린다', async () => {
    const f = features({ LAUNCHER_URL: 'http://launcher.test' });
    const talk = await loadChatTools(f, chat);
    expect(Object.keys(talk.tools)).toEqual([]);
    expect(talk.guides).toEqual([NO_IMAGE_GUIDE]);
    expect((await loadTaskTools(f, { userId: 'u', taskId: 't' })).has('make_image')).toBe(false);
  });

  it('스텁이면 대화는 작업에 넘기고, 작업은 그림과 시험용 표시를 낸다', async () => {
    const userId = await newSettingUser(e);
    const f = features({ IMAGE_PROVIDER: 'stub', LAUNCHER_URL: 'http://launcher.test' });
    expect((await loadChatTools(f, { ...chat, userId })).startsTask).toEqual(['make_image', 'edit_image']);
    const { taskId } = await seedTask(e, userId);
    const task = await loadTaskTools(f, { userId, taskId });
    const made = await task.run({ id: 'c1', name: 'make_image', input: { prompt: '파란 바다' } });
    expect(made).toMatchObject({ ok: true, label: '그림을 만들었어요' });
    expect(made.text).toContain('부탁한 그림은 그려지지 않았다');
    expect(made.text).toContain('잠시 뒤 다시 부탁하면 된다고 말하지 않는다');

    const [file] = await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
    expect(file).toMatchObject({ name: '그림.png', mime: 'image/png' });
    expect([...(await store.get(file!.objectKey))!.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const posted = await e.t.db.select({ kind: messages.kind, body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq));
    expect(posted.slice(-2)).toMatchObject([{ kind: 'file' }, { kind: 'text', body: { text: STUB_IMAGE_MARK } }]);
  });

  it('첨부한 그림을 고치면 새 파일이 남고 원래 파일은 그대로다. 남의 파일과 그림이 아닌 것은 고치지 않는다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId);
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '배경 지워 줘' }, clientId: 'edit-1' });
    const bytes = new Uint8Array([1, 2, 3]);
    const upload = async (owner: string, name: string, mime: string) => {
      const objectKey = `users/${owner}/uploads/${randomUUID()}`;
      await store.put(objectKey, bytes, mime);
      const [row] = await e.t.db.insert(artifacts).values({ userId: owner, name, mime, size: 3, objectKey, clientId: randomUUID(), ...(owner === userId ? { messageId: message.id } : {}), tainted: true }).returning();
      return row!;
    };
    const photo = await upload(userId, '바다.jpg', 'image/jpeg');
    const note = await upload(userId, '메모.txt', 'text/plain');
    const theirs = await upload(await newSettingUser(e), '남의것.png', 'image/png');

    const task = await loadTaskTools(features({ IMAGE_PROVIDER: 'stub', LAUNCHER_URL: 'http://launcher.test' }), { userId, taskId });
    for (const fileId of [note.id, theirs.id, 'x']) expect(await task.run({ id: 'n', name: 'edit_image', input: { fileId, prompt: '고쳐' } })).toMatchObject({ ok: false, label: '그림을 고치지 못했어요' });
    const edited = await task.run({ id: 'c1', name: 'edit_image', input: { fileId: photo.id, prompt: '배경 지워' } });
    expect(edited).toMatchObject({ ok: true, label: '그림을 고쳤어요' });
    expect(edited.text).toContain('고쳐지지 않았다');

    const [made] = await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
    expect(made).toMatchObject({ name: '바다-2.png', mime: 'image/png', tainted: true });
    expect([...(await store.get(photo.objectKey))!]).toEqual([1, 2, 3]);
    expect(await e.t.db.select({ name: artifacts.name, deletedAt: artifacts.deletedAt }).from(artifacts).where(eq(artifacts.id, photo.id))).toEqual([{ name: '바다.jpg', deletedAt: null }]);
  });

  it.each([
    ['en', 'image.png'],
    ['ja', '画像.png'],
  ] as const)('파일 이름은 사용자 언어로 짓는다(%s)', async (locale, name) => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ locale }).where(eq(users.id, userId));
    const { taskId } = await seedTask(e, userId);
    const task = await loadTaskTools(features({ IMAGE_PROVIDER: 'stub', LAUNCHER_URL: 'http://launcher.test' }), { userId, taskId });
    await task.run({ id: 'c1', name: 'make_image', input: { prompt: '파란 바다' } });
    const [file] = await e.t.db.select({ name: artifacts.name }).from(artifacts).where(eq(artifacts.taskId, taskId));
    expect(file!.name).toBe(name);
  });
});
