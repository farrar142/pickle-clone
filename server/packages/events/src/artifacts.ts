import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { appendEvent, artifacts, tasks, type Db, type DbExecutor } from '@pickle/db';
import type { WireArtifact } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';
import { scanFile } from './fileScan.js';

type ArtifactRow = typeof artifacts.$inferSelect;

export function toWireArtifact(r: Pick<ArtifactRow, 'id' | 'taskId' | 'name' | 'mime' | 'size' | 'createdAt'> & Partial<Pick<ArtifactRow, 'scan' | 'source'>>): WireArtifact {
  return { ...(r.scan ? { scan: r.scan } : {}), ...(r.source ? { source: r.source } : {}), id: r.id, taskId: r.taskId, name: r.name, mime: r.mime, size: r.size, createdAt: r.createdAt.toISOString() };
}

export interface NewArtifact {
  userId: string;
  /** 작업 밖에서 가져온 파일은 null. */
  taskId: string | null;
  /** 채팅 첨부처럼 다시 열 수 있는 파일의 멱등 키. */
  clientId?: string;
  name: string;
  mime: string;
  size: number;
  /** 객체 저장소에 이미 올린 키. */
  objectKey: string;
  /** 만든 문서의 `content`(명세 18 §3). */
  document?: unknown;
  /** 작업의 표시와 상관없이 바깥 글이다. */
  tainted?: boolean;
  /** 브라우저로 받은 곳의 호스트. */
  source?: string | null;
  /** 올린 내용. 검사기가 켜져 있으면 검사하고 행에는 결과만 남긴다. */
  data?: Uint8Array;
}

/** 파일은 그 작업이 읽은 것의 표시를 이어받는다(명세 08 §10). 이미 붙은 표시는 지우지 않는다. */
export async function inheritedMarks(db: DbExecutor, taskId: string | null, own: { tainted?: boolean; pcRead?: boolean } = {}) {
  const [task] = taskId ? await db.select({ tainted: tasks.tainted, pcRead: tasks.pcRead }).from(tasks).where(eq(tasks.id, taskId)) : [];
  return { tainted: !!own.tainted || !!task?.tainted, pcRead: !!own.pcRead || !!task?.pcRead };
}

/** 보관함 행과 `artifact.created` 이벤트를 한 트랜잭션에 쓴다. 발행은 커밋 뒤. */
export async function recordArtifact(db: Db, redis: Redis, { data, ...a }: NewArtifact): Promise<WireArtifact> {
  const scan = data ? await scanFile(data, a.name) : null;
  const { wire, env } = await db.transaction(async (tx) => {
    const [row] = await tx.insert(artifacts).values({ ...a, scan, ...(await inheritedMarks(tx, a.taskId, a)) }).returning();
    const wire = toWireArtifact(row!);
    const ev = await appendEvent(tx, a.userId, 'artifact.created', { artifact: wire });
    return { wire, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope };
  });
  await publishEnvelope(redis, a.userId, env);
  return wire;
}

/** 이 작업의 보관함 파일(이미 모았는지 볼 때). */
export async function artifactsOfTask(db: Db, taskId: string): Promise<ArtifactRow[]> {
  return db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
}
