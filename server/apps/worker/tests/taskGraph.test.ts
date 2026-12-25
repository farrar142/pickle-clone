/** graph 엔진만의 약속: 그래프 모양, 저장이 카드와 함께 가는 것, 이어 갈 수 없는 체크포인트, 표 모양, 바깥 추적. */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { awaitAllCallbacks } from '@langchain/core/callbacks/promises';
import { Annotation, Command, END, START, StateGraph, interrupt } from '@langchain/langgraph';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionRequests, tasks, withConnection } from '@pickle/db';
import { applyPermissionAnswerTx } from '@pickle/events';
import { engineOf } from '../src/graph/engine.js';
import { buildGraph } from '../src/graph/graph.js';
import { dropCheckpoints, hasCheckpoint } from '../src/graph/rows.js';
import { storedSaver, TaskSaver } from '../src/graph/saver.js';
import type { Desk } from '../src/loop/desk.js';
import { CHANNELS, freshState } from '../src/loop/state.js';
import { reclaimStalledTask } from '../src/recovery.js';
import { resumeTask, runTask, type TaskDeps } from '../src/task.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
let handler: (p: Prompt, n: number) => unknown = () => textReply('끝냈어요');
const scripted = scriptedRouter((p, n) => handler(p, n));
const deps = (more: Partial<TaskDeps> = {}): TaskDeps => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer(), ...more });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const ask = (id: string, title = '차 주문') => ({ id, name: 'ask_permission', input: { emoji: '🛒', title, rows: [{ label: '수량', value: '1' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } });
const rowOf = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const openRequest = async (taskId: string) => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).find((r) => r.status === 'open')!;
const press = async (userId: string, taskId: string) => {
  const r = await openRequest(taskId);
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId, optionId: 'o1', answerText: '주문하기', answeredBy: 'button', declined: false, at: new Date() }, async () => null));
  return r.id;
};
const rows = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => ((await e.t.db.execute(query)) as unknown as { rows: T[] }).rows;
const countOf = async (table: string, thread: string) => Number((await rows<{ n: string }>(sql`select count(*) as n from ${sql.identifier(table)} where thread_id = ${thread}`))[0]!.n);
/** 값 채널 가운데 blob 행이 없는 것. */
const missingBlobs = async (thread: string) =>
  (
    await rows<{ channel: string }>(sql`
      select v.key as channel from checkpoints c, jsonb_each_text(c.checkpoint -> 'channel_versions') v
      where c.thread_id = ${thread} and v.key in (${sql.join(CHANNELS.map((n) => sql`${n}`), sql`, `)})
        and not exists (select 1 from checkpoint_blobs b where b.thread_id = c.thread_id and b.channel = v.key and b.version = v.value and b.type <> 'empty')`)
  ).map((r) => r.channel);

/** 컨테이너를 열지 않고 카드 앞에서 job 이 끝난 graph 작업. */
async function paused() {
  const userId = await newSettingUser(e);
  const { taskId } = await seedTask(e, userId, [ask('p1')]);
  await e.t.db.update(tasks).set({ engine: 'graph' }).where(eq(tasks.id, taskId));
  await runTask(deps(), taskId);
  expect(await rowOf(taskId)).toMatchObject({ status: 'awaiting_permission', engine: 'graph', resume: null });
  return { userId, taskId };
}

describe('엔진 고르기', () => {
  it.each([
    [[], 'loop'],
    [['off', 'u'], 'loop'],
    [['other'], 'loop'],
    [['other', 'u'], 'graph'],
    [['*'], 'graph'],
  ])('%j → %s', (users, engine) => {
    expect(engineOf(users, 'u')).toBe(engine);
  });

  it('처음 집을 때 적고, 이어 갈 때는 설정이 바뀌어도 그대로다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [ask('p1')]);
    await e.t.db.update(tasks).set({ engine: null }).where(eq(tasks.id, taskId));
    handler = () => textReply('주문했어요');
    await runTask(deps({ graphUsers: [userId] }), taskId);
    expect(await rowOf(taskId)).toMatchObject({ engine: 'graph' });
    await resumeTask(deps({ graphUsers: ['off'] }), taskId, await press(userId, taskId));
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded', engine: 'graph' });
    expect(await countOf('checkpoints', taskId)).toBe(0);
    expect(await countOf('checkpoint_blobs', taskId)).toBe(0);
  });
});

describe('그래프 모양', () => {
  it('노드·채널·간선은 멈춘 작업이 기대는 것이다', async () => {
    const graph = buildGraph({} as Desk, freshState(), {}, new TaskSaver(storedSaver(e.t.db)));
    const nodes = ['enter', 'think', 'tool', 'ask', 'takeover', 'pause', 'finish', 'end_job'];
    expect(Object.keys(graph.nodes)).toEqual(['__start__', ...nodes]);
    expect(CHANNELS).toEqual(['messages', 'seq', 'files', 'fileWriteTried', 'fileWritten', 'lastToolOk', 'acted', 'touchedAfterAnswer', 'everTouched', 'permitted', 'refusedIdle', 'mustAsk', 'limitRefused', 'stepBase', 'askBase', 'changedAt', 'askedHosts', 'results', 'pc', 'vaultMark']);
    expect(Object.keys(graph.channels).sort()).toEqual([...CHANNELS, '__start__', '__pregel_tasks', ...nodes.map((n) => `branch:to:${n}`)].sort());
    const next = ['think', 'tool', 'ask', 'takeover', 'pause', 'finish', 'end_job', '__end__'];
    const edges = (await graph.getGraphAsync()).edges.map((edge) => `${edge.source}>${edge.target}`).sort();
    expect(edges).toEqual(['__start__>enter', ...['enter', 'think', 'tool', 'ask', 'takeover', 'pause'].flatMap((n) => next.map((m) => `${n}>${m}`)), 'finish>__end__', 'end_job>__end__'].sort());
  });
});

describe('저장은 카드를 여는 트랜잭션과 함께 간다', () => {
  const SECRET = '화면에서-읽은-글';
  const call = { id: 's1', name: 'screen_read', input: {} };
  const values = (seq: number) => ({
    ...Object.fromEntries(CHANNELS.map((c) => [c, null])),
    seq,
    messages: [{ role: 'tool', content: [{ type: 'tool-result', toolCallId: 's1', toolName: 'screen_read', output: { type: 'text', value: SECRET } }] }],
    results: [{ call, ok: true, text: SECRET }],
  });
  const State = Annotation.Root(Object.fromEntries(CHANNELS.map((c) => [c, Annotation<unknown>()])));
  const graphOf = (saver: TaskSaver) =>
    new StateGraph(State)
      .addNode('wait', () => ({ seq: (interrupt({ callId: 'p' }) as number) + 0 }))
      .addEdge(START, 'wait')
      .addConditionalEdges('wait', (s) => (Number(s.seq) < 3 ? 'wait' : END))
      .compile({ checkpointer: saver });

  it('되돌리면 아무것도 남지 않고, 메모리에서 이은 뒤 옮긴 것은 새 job 이 그대로 읽는다', async () => {
    const thread = 'saver-test';
    const config = { configurable: { thread_id: thread }, durability: 'exit' as const };
    const saver = new TaskSaver(storedSaver(e.t.db));
    const graph = graphOf(saver);
    await graph.invoke(values(0), config);

    await expect(
      withConnection(e.t.db, (db, client) =>
        db.transaction(async () => {
          await saver.write(client, thread);
          throw new Error('카드를 만들지 못했다');
        }),
      ),
    ).rejects.toThrow('카드를 만들지 못했다');
    for (const table of ['checkpoints', 'checkpoint_blobs', 'checkpoint_writes']) expect(await countOf(table, thread)).toBe(0);

    // 열지 못한 대기와 그다음 대기를 메모리에서 지나, 세 번째 대기에서 옮긴다.
    await graph.invoke(new Command({ resume: 1 }), config);
    await graph.invoke(new Command({ resume: 2 }), config);
    await withConnection(e.t.db, (db, client) => db.transaction(() => saver.write(client, thread)));
    saver.commit();

    expect(await countOf('checkpoints', thread)).toBe(1);
    expect(await missingBlobs(thread)).toEqual([]);
    const stored = (await storedSaver(e.t.db).getTuple(config))!.checkpoint.channel_values;
    expect(stored).toMatchObject({ seq: 2, results: [{ call, ok: true, text: '(화면 내용)' }], mustAsk: null });
    expect(JSON.stringify(stored)).not.toContain(SECRET);
    const dump = await rows(sql`select convert_from(blob, 'UTF8') as v from checkpoint_blobs where thread_id = ${thread} and blob is not null union all select convert_from(blob, 'UTF8') from checkpoint_writes where thread_id = ${thread}`);
    expect(JSON.stringify(dump)).not.toContain(SECRET);

    const again = graphOf(new TaskSaver(storedSaver(e.t.db)));
    expect((await again.invoke(new Command({ resume: 3 }), config)).seq).toBe(3);
    await dropCheckpoints(e.t.db, thread);
    expect(await hasCheckpoint(e.t.db, thread)).toBe(false);
  });

  it('카드와 함께 생기고, 작업이 끝나거나 지워지면 함께 없어진다', async () => {
    const a = await paused();
    expect(await countOf('checkpoints', a.taskId)).toBe(1);
    expect(await missingBlobs(a.taskId)).toEqual([]);
    await e.t.db.update(tasks).set({ status: 'failed' }).where(eq(tasks.id, a.taskId));
    for (const table of ['checkpoints', 'checkpoint_blobs', 'checkpoint_writes']) expect(await countOf(table, a.taskId)).toBe(0);
  });

  it('쥔 채 답을 두 번 받은 뒤 내려놓은 대기를 새 job 이 잇는다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    await e.t.db.update(tasks).set({ engine: 'graph' }).where(eq(tasks.id, taskId));
    const asked = ['p1', 'p2', 'p3'];
    handler = (p) => {
      const next = asked.find((id) => !p.json.includes(`"${id}"`));
      return next ? toolReply([ask(next, `차 ${next}`)]) : textReply('주문했어요');
    };
    const stop = new AbortController();
    let held = 0;
    let answering = Promise.resolve<unknown>(undefined);
    await runTask(deps({ stop: stop.signal, permission: { pollMs: 5 }, onHeld: () => void (answering = ++held < 3 ? press(userId, taskId) : Promise.resolve(stop.abort())) }), taskId);
    await answering;
    expect(held).toBe(3);
    expect(await rowOf(taskId)).toMatchObject({ status: 'awaiting_permission' });
    expect(await missingBlobs(taskId)).toEqual([]);
    await resumeTask(deps(), taskId, await press(userId, taskId));
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
    for (const id of asked) expect(scripted.seen.at(-1)!.json).toContain(`"${id}"`);
  });

  it('도구를 부르기 전에 죽은 재개는 체크포인트가 있으면 허락 대기로 돌아간다', async () => {
    const a = await paused();
    await e.t.db.update(tasks).set({ status: 'provisioning' }).where(eq(tasks.id, a.taskId));
    await reclaimStalledTask({ db: e.t.db, redis: e.redis, computer: new FakeComputer() }, a.taskId);
    expect(await rowOf(a.taskId)).toMatchObject({ status: 'awaiting_permission' });
  });
});

describe('이어 갈 수 없는 체크포인트', () => {
  it.each([
    ['체크포인트가 없다', (id: string) => dropCheckpoints(e.t.db, id)],
    ['다른 호출에서 멈췄다', (id: string) => e.t.db.update(permissionRequests).set({ callId: 'x' }).where(eq(permissionRequests.taskId, id))],
    ['모르는 채널이 있다', async (id: string) => {
      await rows(sql`insert into checkpoint_blobs (thread_id, checkpoint_ns, channel, version, type, blob) values (${id}, '', 'later', '1', 'json', convert_to('1', 'UTF8'))`);
      await rows(sql`update checkpoints set checkpoint = jsonb_set(checkpoint, '{channel_versions,later}', '"1"') where thread_id = ${id}`);
    }],
    ['값 채널의 행이 없다', (id: string) => rows(sql`delete from checkpoint_blobs where thread_id = ${id} and channel = 'seq'`)],
  ])('%s → 도구를 부르지 않고 실패로 닫는다', async (_, breakIt) => {
    const { userId, taskId } = await paused();
    const requestId = await press(userId, taskId);
    await breakIt(taskId);
    const computer = new FakeComputer();
    await resumeTask(deps({ computer }), taskId, requestId);
    expect(await rowOf(taskId)).toMatchObject({ status: 'failed', errorCode: 'engine_mismatch' });
    expect(computer.runs).toEqual([]);
  });
});

/** 저장한 체크포인트 세 표의 행. 고정 자료는 다시 만들지 않고 더하기만 한다. */
interface Fixture {
  checkpoints: Array<Record<string, unknown>>;
  blobs: Array<Record<string, string | null>>;
  writes: Array<Record<string, string | number | null>>;
  values: Record<string, unknown>;
}

async function load(thread: string, f: Fixture): Promise<void> {
  await dropCheckpoints(e.t.db, thread);
  for (const r of f.checkpoints) await rows(sql`insert into checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata) values (${thread}, '', ${r.checkpoint_id}, ${r.parent_checkpoint_id}, ${r.type}, ${JSON.stringify(r.checkpoint)}::jsonb, ${JSON.stringify(r.metadata)}::jsonb)`);
  for (const r of f.blobs) await rows(sql`insert into checkpoint_blobs (thread_id, checkpoint_ns, channel, version, type, blob) values (${thread}, '', ${r.channel}, ${r.version}, ${r.type}, decode(${r.blob}, 'base64'))`);
  for (const r of f.writes) await rows(sql`insert into checkpoint_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, blob, task_path) values (${thread}, '', ${r.checkpoint_id}, ${r.task_id}, ${r.idx}, ${r.channel}, ${r.type}, decode(${r.blob}, 'base64'), ${r.task_path})`);
}

const FIXTURES = new URL('./fixtures/taskCheckpoints.json', import.meta.url);

describe('저장해 둔 체크포인트 잇기', () => {
  it('허락 대기: 채널 값 전체를 읽고 모델 입력·단계 순번·결과를 잇는다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [{ id: 'f1', name: 'file_write', input: { name: '메모.md', content: '# 차' } }]);
    await e.t.db.update(tasks).set({ engine: 'graph' }).where(eq(tasks.id, taskId));
    handler = (p) => (p.json.includes('"p1"') ? textReply('주문했어요') : toolReply([ask('p1')]));
    const stop = new AbortController();
    await runTask(deps({ stop: stop.signal, permission: { pollMs: 5 }, onHeld: () => stop.abort() }), taskId);

    const fixture = (JSON.parse(readFileSync(FIXTURES, 'utf8')) as Record<string, Fixture>).permission!;
    await load(taskId, fixture);
    expect((await storedSaver(e.t.db).getTuple({ configurable: { thread_id: taskId } }))!.checkpoint.channel_values).toEqual(fixture.values);

    await resumeTask(deps(), taskId, await press(userId, taskId));
    expect(await rowOf(taskId)).toMatchObject({ status: 'succeeded' });
    const prompt = scripted.seen.at(-1)!.json;
    expect(prompt).toContain('「주문하기」 버튼을 눌렀다');
    expect(prompt).toContain('메모.md');
  });
});

describe('표', () => {
  it('마이그레이션의 네 표는 라이브러리가 만드는 것과 같다', async () => {
    const pool = (e.t.db as unknown as { $client: ConstructorParameters<typeof PostgresSaver>[0] }).$client;
    await new PostgresSaver(pool, undefined, { schema: 'library' }).setup();
    const TABLES = sql`('checkpoint_migrations', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes')`;
    const columns = (schema: string) => rows(sql`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = ${schema} and table_name in ${TABLES} order by 1, 2`);
    const keys = (schema: string) => rows(sql`select t.table_name, k.column_name, k.ordinal_position from information_schema.table_constraints t join information_schema.key_column_usage k using (constraint_schema, constraint_name, table_name) where t.constraint_type = 'PRIMARY KEY' and t.table_schema = ${schema} and t.table_name in ${TABLES} order by 1, 3`);
    const versions = (schema: string) => rows(sql`select v from ${sql.identifier(schema)}.checkpoint_migrations order by v`);
    expect(await columns('public')).toEqual(await columns('library'));
    expect(await keys('public')).toEqual(await keys('library'));
    expect(await versions('public')).toEqual(await versions('library'));
  });
});

describe('바깥 추적', () => {
  it('환경 변수가 켜져 있어도 작업 내용을 보내지 않는다', async () => {
    let requests = 0;
    const server = createServer((_, res) => {
      requests += 1;
      res.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const env = { LANGSMITH_TRACING: 'true', LANGCHAIN_TRACING_V2: 'true', LANGSMITH_API_KEY: 'fake', LANGSMITH_ENDPOINT: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
    Object.assign(process.env, env);
    try {
      await paused();
      await awaitAllCallbacks();
      expect(requests).toBe(0);
    } finally {
      for (const name of Object.keys(env)) delete process.env[name];
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
