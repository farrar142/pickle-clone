/** 저장해 둔 체크포인트(`fixtures/taskCheckpoints.json`)를 작업의 자리에 옮겨 넣는다. 고정 자료는 다시 만들지 않고 더하기만 한다. */
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import type { Db } from '@pickle/db';
import { dropCheckpoints } from '../src/run/graph/rows.js';
import { storedSaver } from '../src/run/graph/saver.js';

/** 저장한 체크포인트 세 표의 행과, 거기서 읽혀야 하는 채널 값. */
export interface Fixture {
  checkpoints: Array<Record<string, unknown>>;
  blobs: Array<Record<string, string | null>>;
  writes: Array<Record<string, string | number | null>>;
  values: Record<string, unknown>;
}

const FIXTURES = new URL('./fixtures/taskCheckpoints.json', import.meta.url);
export const fixtureOf = (name: string): Fixture => (JSON.parse(readFileSync(FIXTURES, 'utf8')) as Record<string, Fixture>)[name]!;

/** `thread` 의 저장을 고정 자료로 바꾸고, 읽힌 채널 값 전체가 기대와 같은지 본다. */
export async function loadFixture(db: Db, thread: string, f: Fixture): Promise<void> {
  await dropCheckpoints(db, thread);
  for (const r of f.checkpoints) await db.execute(sql`insert into checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata) values (${thread}, '', ${r.checkpoint_id}, ${r.parent_checkpoint_id}, ${r.type}, ${JSON.stringify(r.checkpoint)}::jsonb, ${JSON.stringify(r.metadata)}::jsonb)`);
  for (const r of f.blobs) await db.execute(sql`insert into checkpoint_blobs (thread_id, checkpoint_ns, channel, version, type, blob) values (${thread}, '', ${r.channel}, ${r.version}, ${r.type}, decode(${r.blob}, 'base64'))`);
  for (const r of f.writes) await db.execute(sql`insert into checkpoint_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, blob, task_path) values (${thread}, '', ${r.checkpoint_id}, ${r.task_id}, ${r.idx}, ${r.channel}, ${r.type}, decode(${r.blob}, 'base64'), ${r.task_path})`);
  expect((await storedSaver(db).getTuple({ configurable: { thread_id: thread } }))!.checkpoint.channel_values).toEqual(f.values);
}
