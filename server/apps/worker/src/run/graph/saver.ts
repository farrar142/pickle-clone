/**
 * 그래프의 체크포인터. 저장은 메모리에 모았다가 대기 카드를 여는 트랜잭션에 옮겨 적는다: 카드와 이어 갈 자리가
 * 함께 생기거나 함께 없다. 화면에서 읽은 글은 옮길 때 가린다.
 */
import { MemorySaver, type BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import type { ModelMessage } from 'ai';
import type pg from 'pg';
import type { Db } from '@pickle/db';
import { hideScreen, shrinkHistory } from '../../base/history.js';
import { CHANNELS, hideResults, type ToolResults } from '../loop/state.js';

type Config = Parameters<BaseCheckpointSaver['put']>[0];
type Checkpoint = Parameters<BaseCheckpointSaver['put']>[1];

export const storedSaver = (db: Db): PostgresSaver => new PostgresSaver((db as Db & { $client: pg.Pool }).$client);

const threadOf = (threadId: string): Config => ({ configurable: { thread_id: threadId } });

/** 저장 경로의 설정에서 자리를 가리키는 것만 남긴다. */
const place = ({ configurable: c }: Config): Config => ({ configurable: { thread_id: c?.thread_id, checkpoint_ns: c?.checkpoint_ns ?? '', ...(c?.checkpoint_id ? { checkpoint_id: c.checkpoint_id } : {}) } });

function mask(channel: string, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (channel === 'messages') return shrinkHistory(hideScreen(value as ModelMessage[]));
  if (channel === 'results') return hideResults(value as ToolResults);
  if (channel === '__start__') return maskAll(value as Record<string, unknown>);
  return value;
}

const maskAll = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, mask(k, v)]));

/** 열린 트랜잭션의 연결로만 적는 풀: 라이브러리의 `BEGIN`·`COMMIT`·`ROLLBACK` 은 건너뛴다. */
function boundPool(client: pg.PoolClient): pg.Pool {
  const query = (text: string | pg.QueryConfig, values?: unknown[]) => client.query(text as string, values);
  const inner = (text: string | pg.QueryConfig, values?: unknown[]) => (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(typeof text === 'string' ? text : text.text) ? Promise.resolve({ rows: [], rowCount: 0 }) : query(text, values));
  return { query, connect: async () => ({ query: inner, release: () => {} }) } as unknown as pg.Pool;
}

export class TaskSaver extends MemorySaver {
  /** 아직 DB 에 없는 저장, 부른 차례대로. */
  private readonly log: Array<(to: PostgresSaver) => Promise<unknown>> = [];
  private written = 0;
  /** DB 에서 처음 읽은 자리. `load` 가 읽은 것을 잇는 실행도 쓴다: 그 사이에 다시 읽지 않는다. */
  private readonly read = new Map<string, () => Promise<unknown>>();

  constructor(private readonly stored: PostgresSaver) {
    super();
  }

  /** 되돌린 트랜잭션 뒤에 다시 적어도 값 행의 판 번호가 겹치지 않아야 한다. */
  override getNextVersion(current: number | undefined): number {
    return this.stored.getNextVersion(current);
  }

  override async getTuple(config: Config): ReturnType<MemorySaver['getTuple']> {
    const mine = await super.getTuple(config);
    if (mine) return mine;
    const key = JSON.stringify(place(config));
    const kept = this.read.get(key);
    // 단계가 이력을 그 자리에서 늘리므로 부를 때마다 새 사본을 낸다.
    if (kept) return kept() as ReturnType<MemorySaver['getTuple']>;
    const tuple = await this.stored.getTuple(config);
    if (tuple) this.read.set(key, this.freeze(tuple));
    return tuple;
  }

  /** 부른 때의 값을 떠 둔다: 단계가 이력을 그 자리에서 늘린다. 직렬화는 부르는 즉시 끝난다. */
  private freeze<T>(value: T): () => Promise<T> {
    const frozen = this.serde.dumpsTyped(value);
    return async () => (await this.serde.loadsTyped(...(await frozen))) as T;
  }

  override async put(config: Config, checkpoint: Checkpoint, metadata: Parameters<BaseCheckpointSaver['put']>[2], newVersions?: Parameters<BaseCheckpointSaver['put']>[3]) {
    const frozen = this.freeze({ config: place(config), checkpoint, metadata, newVersions: newVersions ?? checkpoint.channel_versions });
    this.log.push(async (to) => {
      const a = await frozen();
      await to.put(a.config, { ...a.checkpoint, channel_values: maskAll(a.checkpoint.channel_values) }, a.metadata, a.newVersions);
    });
    return super.put(config, checkpoint, metadata);
  }

  override async putWrites(config: Config, writes: Parameters<BaseCheckpointSaver['putWrites']>[1], taskId: string, taskPath?: string) {
    const frozen = this.freeze({ config: place(config), writes });
    this.log.push(async (to) => {
      const a = await frozen();
      await to.putWrites(a.config, a.writes.map(([channel, value]) => [channel, mask(channel as string, value)] as (typeof a.writes)[number]), taskId, taskPath);
    });
    return super.putWrites(config, writes, taskId, taskPath);
  }

  /** 모은 저장을 `client` 의 트랜잭션에 적고 이어 갈 수 있는지 읽어 본다. 커밋한 뒤 [commit] 을 부른다. */
  async write(client: pg.PoolClient, threadId: string): Promise<void> {
    const to = new PostgresSaver(boundPool(client), this.serde);
    const count = this.log.length;
    for (const entry of this.log.slice(0, count)) await entry(to);
    await to.prune([threadId], { strategy: 'keep_latest' });
    const values = (await to.getTuple(threadOf(threadId)))?.checkpoint.channel_values;
    if (!values || CHANNELS.some((c) => values[c] === undefined)) throw new Error('checkpoint_incomplete');
    this.written = count;
  }

  commit(): void {
    this.log.splice(0, this.written);
    this.written = 0;
  }
}
