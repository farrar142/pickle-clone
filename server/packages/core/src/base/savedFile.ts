import type { Redis } from 'ioredis';
import type { Db } from '@pickle/db';
import { artifactsOfTask, postMessage, recordArtifact } from '@pickle/events';
import { artifactKey, sanitizeFileName, type ObjectStore } from '@pickle/storage';

/** 보관함 이름 정하기: 허용 문자만 남기고 확장자를 그대로 둔다(`이름-2.docx`). `taken` 은 이미 있는 이름. */
export function fileNames(paths: string[], taken: string[] = []): string[] {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  return paths.map((p) => {
    let name = sanitizeFileName(p);
    if (name.startsWith('.')) name = `file${name}`;
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let out = name;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = `${stem}-${n}${ext}`;
    used.add(out.toLowerCase());
    return out;
  });
}

/** 만든 파일 하나를 결과 파일처럼 올리고 말풍선을 낸다. 같은 작업에 있는 이름이면 번호를 붙인다. */
export async function saveFile(o: { db: Db; redis: Redis; store: ObjectStore; userId: string; taskId: string; name: string; mime: string; data: Uint8Array; document?: unknown; tainted?: boolean }) {
  const [name] = fileNames([o.name], (await artifactsOfTask(o.db, o.taskId)).map((a) => a.name));
  const objectKey = artifactKey(o.userId, o.taskId, name!);
  await o.store.put(objectKey, o.data, o.mime);
  const art = await recordArtifact(o.db, o.redis, { userId: o.userId, taskId: o.taskId, name: name!, mime: o.mime, size: o.data.byteLength, objectKey, data: o.data, ...(o.document === undefined ? {} : { document: o.document }), ...(o.tainted ? { tainted: true } : {}) });
  await postMessage(o.db, o.redis, {
    userId: o.userId,
    role: 'pickle',
    kind: 'file',
    body: { artifactId: art.id, name: art.name, mime: art.mime, size: art.size, ...(art.scan ? { scan: art.scan } : {}) },
    clientId: `task-file:${o.taskId}:${name}`,
    ...(o.tainted ? { tainted: true } : {}),
  });
  return art;
}
