import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendEvent, events, users } from '../src/index.js';
import { eq } from 'drizzle-orm';
import { createTestDb, type TestDb } from '../src/testing.js';

const worker = fileURLToPath(new URL('./append-worker.mjs', import.meta.url));

interface Worker {
  ready: Promise<void>;
  start(): void;
  result: Promise<number[]>;
}

/** 자식 프로세스를 띄운다. 연결을 맺고 `ready` 를 알리면 `start()` 로 시작 신호를 보낸다. */
function runWorker(env: Record<string, string>): Worker {
  const child = spawn(process.execPath, [worker], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  let onReady: () => void;
  let onFail: (e: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    onReady = resolve;
    onFail = reject;
  });
  child.stdout.on('data', (d) => {
    out += d;
    if (out.startsWith('ready\n')) {
      out = out.slice('ready\n'.length);
      onReady();
    }
  });
  child.stderr.on('data', (d) => (err += d));
  const result = new Promise<number[]>((resolve, reject) => {
    child.on('close', (code) => {
      if (code === 0) return resolve(JSON.parse(out));
      const error = new Error(`worker ${code}: ${err}`);
      onFail(error); // 준비 전에 죽었으면 준비 대기도 끝낸다
      reject(error);
    });
  });
  return { ready, start: () => child.stdin.write('go\n'), result };
}

describe('appendEvent', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.drop();
  });

  const newUser = async () => (await t.db.insert(users).values({}).returning())[0]!;

  it('1 부터 차례로 번호를 주고 사용자마다 따로 센다', async () => {
    const a = await newUser();
    const b = await newUser();
    expect((await appendEvent(t.db, a.id, 't', { n: 1 })).seq).toBe(1);
    expect((await appendEvent(t.db, a.id, 't', { n: 2 })).seq).toBe(2);
    expect((await appendEvent(t.db, b.id, 't', { n: 1 })).seq).toBe(1);
    const [row] = await t.db.select().from(users).where(eq(users.id, a.id));
    expect(row!.lastEventSeq).toBe(2);
  });

  it('바깥 트랜잭션이 되돌려지면 번호도 돌아온다', async () => {
    const a = await newUser();
    await appendEvent(t.db, a.id, 't', {});
    await expect(
      t.db.transaction(async (tx) => {
        await appendEvent(tx as unknown as typeof t.db, a.id, 't', {});
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect((await appendEvent(t.db, a.id, 't', {})).seq).toBe(2);
    const rows = await t.db.select().from(events).where(eq(events.userId, a.id));
    expect(rows.map((r) => r.seq).sort()).toEqual([1, 2]);
  });

  it('없는 사용자는 오류', async () => {
    await expect(appendEvent(t.db, '00000000-0000-0000-0000-000000000000', 't', {})).rejects.toThrow('사용자가 없다');
  });

  it('서로 다른 프로세스 둘이 동시에 써도 번호가 빠짐·중복 없이 이어진다', async () => {
    const a = await newUser();
    const count = 40;
    const base = { DATABASE_URL: t.url, USER_ID: a.id, COUNT: String(count) };
    const workers = [runWorker({ ...base, TAG: 'x' }), runWorker({ ...base, TAG: 'y' })];
    // 둘 다 연결을 맺은 뒤 동시에 시작시킨다.
    await Promise.all(workers.map((w) => w.ready));
    for (const w of workers) w.start();
    const [x, y] = await Promise.all(workers.map((w) => w.result));
    // 각 프로세스가 받은 번호는 자기 안에서 늘어난다.
    for (const seqs of [x!, y!]) expect([...seqs].sort((p, q) => p - q)).toEqual(seqs);
    // 합치면 1..2*count 가 한 번씩.
    expect([...x!, ...y!].sort((p, q) => p - q)).toEqual(Array.from({ length: count * 2 }, (_, i) => i + 1));
    // 번호 순서대로 저장돼 있고, 한 프로세스의 쓰기 순서(i)도 번호 순서를 따른다.
    const rows = await t.db.select().from(events).where(eq(events.userId, a.id)).orderBy(events.seq);
    expect(rows).toHaveLength(count * 2);
    for (const tag of ['x', 'y']) {
      const is = rows.map((r) => r.payload as { tag: string; i: number }).filter((p) => p.tag === tag).map((p) => p.i);
      expect(is).toEqual(Array.from({ length: count }, (_, i) => i));
    }
    const [u] = await t.db.select().from(users).where(eq(users.id, a.id));
    expect(u!.lastEventSeq).toBe(count * 2);
  });
});
