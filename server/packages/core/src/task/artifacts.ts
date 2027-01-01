import type { Redis } from 'ioredis';
import type { OutputStore, ToolOutcome } from '@pickle/computer';
import type { Db } from '@pickle/db';
import { postMessage, recordArtifact } from '@pickle/events';
import { artifactKey, sanitizeFileName, stepOutputKey, type ObjectStore } from '@pickle/storage';

export { fileNames, saveFile } from '../base/savedFile.js';

/** 보관함에 모으는 결과 파일: md 문서와 웹 페이지(명세 21 §16.5). */
const RESULT_EXT = /\.(md|html?)$/i;
export const HTML_MIME = 'text/html';
const mimeOf = (name: string) => (/\.md$/i.test(name) ? MD_MIME : HTML_MIME);

export interface ResultFile {
  /** 작업 폴더 기준 경로(`file_write` 가 돌려준 값). */
  path: string;
  content: string;
}

/**
 * 성공한 `file_write` 호출에서 결과 md 를 모은다(명세 §9 「결과 파일」). 컨테이너를 다시 읽지 않고 호출 입력의 내용을 쓴다.
 * 같은 경로를 여러 번 썼으면 마지막 내용(append 면 이어 붙인 내용), 순서는 처음 쓴 순서.
 */
export class ResultFiles {
  private readonly files = new Map<string, string>();

  record(call: { name: string; input: unknown }, outcome: ToolOutcome): void {
    if (call.name !== 'file_write' || !outcome.ok || !outcome.file) return;
    const input = call.input as { content?: unknown; append?: unknown } | null;
    const content = input?.content;
    if (typeof content !== 'string' || !RESULT_EXT.test(outcome.file.path)) return;
    // append 는 컴퓨터 쪽과 같이 앞 내용에 이어 붙인다(긴 문서를 나눠 쓰는 길).
    const prev = input?.append === true ? (this.files.get(outcome.file.path) ?? '') : '';
    this.files.set(outcome.file.path, prev + content);
  }

  /** 이어갈 이력에 담아 둔 파일을 되살린다. */
  restore(files: ResultFile[]): void {
    for (const f of files) this.files.set(f.path, f.content);
  }

  get size(): number {
    return this.files.size;
  }

  list(): ResultFile[] {
    return [...this.files].map(([path, content]) => ({ path, content }));
  }
}

/**
 * 보관함 이름 정하기: 허용 문자(한글·영문·숫자·`-_.`)만 남기고, 폴더가 달라 이름이 겹치면 `이름-2.md`, `이름-3.md`.
 * 정리하다 확장자가 사라지면 다시 붙인다.
 */
export function artifactNames(paths: string[]): string[] {
  const taken = new Set<string>();
  return paths.map((p) => {
    let name = sanitizeFileName(p);
    if (name.startsWith('.')) name = `file${name}`; // 앞이 다 지워져 확장자만 남은 경우
    const ext = RESULT_EXT.exec(p)?.[0] ?? '.md';
    if (!RESULT_EXT.test(name)) name = `${name}${ext}`;
    let out = name;
    for (let n = 2; taken.has(out.toLowerCase()); n++) out = name.replace(RESULT_EXT, (e) => `-${n}${e}`);
    taken.add(out.toLowerCase());
    return out;
  });
}

export const MD_MIME = 'text/markdown';

/**
 * 결과 md 를 MinIO 에 올리고 `artifacts` 행·`artifact.created`·파일 카드 말풍선(`kind: file`)을 만든다.
 * 같은 작업을 다시 돌려도 파일 카드가 겹치지 않도록 말풍선의 clientId 는 작업·이름으로 정한다.
 */
export async function saveResultFiles(o: { db: Db; redis: Redis; store: ObjectStore; userId: string; taskId: string; files: ResultFile[] }): Promise<void> {
  const names = artifactNames(o.files.map((f) => f.path));
  for (const [i, f] of o.files.entries()) {
    const name = names[i]!;
    const data = new TextEncoder().encode(f.content);
    const objectKey = artifactKey(o.userId, o.taskId, name);
    const mime = mimeOf(name);
    await o.store.put(objectKey, data, `${mime}; charset=utf-8`);
    const art = await recordArtifact(o.db, o.redis, { userId: o.userId, taskId: o.taskId, name, mime, size: data.byteLength, objectKey, data });
    await postMessage(o.db, o.redis, {
      userId: o.userId,
      role: 'pickle',
      kind: 'file',
      body: { artifactId: art.id, name: art.name, mime: art.mime, size: art.size, ...(art.scan ? { scan: art.scan } : {}) },
      clientId: `task-file:${o.taskId}:${name}`,
    });
  }
}

/** 스크린샷·접근성 트리 원문을 MinIO 에 두고 `task_steps.output_ref` 로 남을 키를 돌려준다. */
export function storeOutputs(store: ObjectStore, userId: string): OutputStore {
  return {
    put: async (o) => {
      const key = stepOutputKey(userId, o.taskId, o.seq, o.kind);
      await store.put(key, o.data, o.mime);
      return key;
    },
  };
}
