/** 브라우저와 보관함 사이의 파일(명세 21 §16.18): 허락받은 파일만 올리고, 받은 파일은 출처와 함께 보관함에 넣는다. */
import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { MAX_TRANSFER_BYTES, type ToolOutcome, type UploadFile } from '@pickle/computer';
import { artifacts, permissionRequests, taskSteps, type Db } from '@pickle/db';
import { postMessage, recordArtifact } from '@pickle/events';
import type { ToolConfirm } from '@pickle/core/base/feature.js';
import { artifactKey, HEAD_BYTES, sanitizeFileName, sniff, type ObjectStore } from '@pickle/storage';
import type { Redis } from 'ioredis';
import type { ComputerSession } from './computer.js';

/** 한 작업에서 브라우저가 보관함에 넣는 파일 수. */
export const BROWSER_FILES_PER_TASK = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Upload = { error: string } | { card: ToolConfirm } | { file: UploadFile; hash: string };

/** 사이트·파일 한 벌에 받은 허락이 남았으면 그 파일을, 없으면 허락 카드를 돌려준다. 허락 하나로 한 번 올린다. */
export async function prepareUpload(o: { db: Db; store: ObjectStore | undefined; session: ComputerSession | null; userId: string; taskId: string }, input: unknown): Promise<Upload> {
  const { ref, file } = (input ?? {}) as { ref?: unknown; file?: unknown };
  if (!o.store) return { error: '보관함을 쓸 수 없어 파일을 올리지 못한다.' };
  if (!o.session?.uploadTarget) return { error: '올릴 칸이 있는 페이지를 먼저 browser_open 으로 열고 browser_read 로 읽는다.' };
  if (typeof file !== 'string' || !UUID.test(file)) return { error: 'file 은 보관함 파일의 id 다. find_attachments 로 찾거나, 어느 파일인지 사용자에게 묻는다.' };
  const [row] = await o.db.select().from(artifacts).where(and(eq(artifacts.id, file), eq(artifacts.userId, o.userId), isNull(artifacts.deletedAt)));
  if (!row || !row.objectKey) return { error: '보관함에 없는 파일이다. 어느 파일인지 사용자에게 묻는다.' };
  if (row.size > MAX_TRANSFER_BYTES) return { error: '파일이 너무 커서 올리지 못한다.' };
  let target: { host: string; to: string | null };
  try {
    target = await o.session.uploadTarget(ref);
  } catch (e) {
    return { error: e instanceof Error ? e.message.split('\n')[0]! : String(e) };
  }
  if (!target.host) return { error: '이 페이지에는 파일을 올리지 않는다.' };
  const hash = createHash('sha256').update(`${row.id}\n${target.host}\n${target.to ?? ''}`).digest('hex');
  if ((await approvals(o.db, o.taskId, hash)) > (await uploaded(o.db, o.taskId, hash))) {
    const data = await o.store.get(row.objectKey);
    if (!data) return { error: '보관함에서 파일을 읽지 못했다.' };
    return { file: { name: row.name, mime: row.mime, data }, hash };
  }
  return {
    card: {
      emoji: '📤',
      title: '파일을 올릴까요?',
      rows: [
        { label: '사이트', value: target.host },
        ...(target.to ? [{ label: '보내는 곳', value: target.to }] : []),
        { label: '파일', value: row.name },
        ...(row.scan === 'flagged' ? [{ label: '파일 검사', value: '위험할 수 있어요' }] : []),
      ],
      pin: { serverId: 'browser', tool: 'browser_upload', hash },
    },
  };
}

async function approvals(db: Db, taskId: string, hash: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(permissionRequests)
    .where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.status, 'answered'), sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${permissionRequests.options}) o WHERE o->>'id' = ${permissionRequests.optionId} AND o->'mcp'->>'hash' = ${hash})`));
  return row!.n;
}

async function uploaded(db: Db, taskId: string, hash: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(taskSteps)
    .where(and(eq(taskSteps.taskId, taskId), eq(taskSteps.tool, 'browser_upload'), sql`${taskSteps.input}->>'uploadHash' = ${hash}`));
  return row!.n;
}

/** 브라우저가 건넨 파일을 보관함에 넣고 채팅에 파일 말풍선을 띄운다. 바깥에서 온 글이라 표시를 켠다. */
export async function keepBrowserFile(
  o: { db: Db; redis: Redis; store: ObjectStore | undefined; userId: string; taskId: string; seq: number },
  file: NonNullable<ToolOutcome['attach']>,
): Promise<{ ok: boolean; text: string }> {
  if (!o.store) return { ok: false, text: '보관함을 쓸 수 없어 저장하지 못했다.' };
  const kept = await o.db.select({ name: artifacts.name }).from(artifacts).where(and(eq(artifacts.taskId, o.taskId), isNull(artifacts.deletedAt)));
  if (kept.length >= BROWSER_FILES_PER_TASK) return { ok: false, text: `한 작업에서 보관함에 넣는 파일은 ${BROWSER_FILES_PER_TASK}개까지다.` };
  const taken = new Set(kept.map((k) => k.name.toLowerCase()));
  const clean = sanitizeFileName(file.name);
  let name = clean;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = clean.replace(/(\.[^.]*)?$/, `-${n}$1`);
  const data = Buffer.from(file.data);
  const mime = sniff(data.subarray(0, HEAD_BYTES), name).mime;
  const objectKey = artifactKey(o.userId, o.taskId, name);
  await o.store.put(objectKey, data, mime);
  const art = await recordArtifact(o.db, o.redis, { userId: o.userId, taskId: o.taskId, name, mime, size: data.byteLength, objectKey, data, tainted: true, source: file.source });
  await postMessage(o.db, o.redis, {
    userId: o.userId,
    role: 'pickle',
    kind: 'file',
    body: { artifactId: art.id, name: art.name, mime: art.mime, size: art.size, ...(art.scan ? { scan: art.scan } : {}), ...(art.source ? { source: art.source } : {}) },
    clientId: `task-file:${o.taskId}:${name}`,
    tainted: true,
  });
  return { ok: true, text: `보관함에 「${name}」(${art.id}) 이름으로 넣고 채팅에 보였다.${art.scan === 'flagged' ? ' 위험할 수 있는 파일로 표시됐다.' : ''}` };
}
