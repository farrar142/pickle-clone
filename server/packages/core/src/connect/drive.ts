// 연결한 구글 계정의 드라이브(명세 21 §16.35): 찾기·받기·올리기·덮어쓰기. 요청은 연결의 자격(`AuthedFetch`)으로 보낸다.
import { randomBytes } from 'node:crypto';
import type { AuthedFetch } from './authed.js';

/** 받거나 올리는 파일의 상한. */
export const DRIVE_MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** 본문이 1MiB 를 넘는 올리기. */
const LARGE_TIMEOUT_MS = 120_000;
const FIELDS = 'id,name,mimeType,size,modifiedTime,headRevisionId,appProperties';

/** 드라이브의 문서 형식은 내려받을 때 오피스 형식으로 바꾼다. */
const EXPORTS: Record<string, { ext: string; mime: string }> = {
  'application/vnd.google-apps.document': { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  'application/vnd.google-apps.spreadsheet': { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  'application/vnd.google-apps.presentation': { ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
};

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime: string;
  headRevisionId?: string;
  appProperties?: Record<string, string>;
}

/** 구글 문서·시트·슬라이드. 오피스 형식으로 바꿔 고치면 서식이 일부 빠질 수 있다. */
export const driveNative = (f: DriveFile): boolean => f.mimeType in EXPORTS;

export class DriveError extends Error {
  constructor(readonly status: number) {
    super(`drive ${status}`);
  }
}

/** 내려받은 것의 이름과 형식. */
export function driveShape(f: DriveFile): { name: string; mime: string } {
  const out = EXPORTS[f.mimeType];
  return out ? { name: f.name.toLowerCase().endsWith(`.${out.ext}`) ? f.name : `${f.name}.${out.ext}`, mime: out.mime } : { name: f.name, mime: f.mimeType };
}

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function driveClient(base: string, send: AuthedFetch) {
  const root = base.replace(/\/+$/, '');
  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const res = await send(`${root}${path}`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), ...init });
    if (!res.ok) throw new DriveError(res.status);
    return res;
  };
  const list = async (q: string): Promise<DriveFile[]> => {
    const params = new URLSearchParams({ q: `${q} and trashed = false and mimeType != 'application/vnd.google-apps.folder'`, pageSize: '20', fields: `files(${FIELDS})` });
    return ((await (await call(`/drive/v3/files?${params}`)).json()) as { files?: DriveFile[] }).files ?? [];
  };
  /** 내용과 설명을 한 번에 보낸다. */
  const write = async (method: 'POST' | 'PATCH', path: string, metadata: object, mime: string, data: Uint8Array): Promise<DriveFile> => {
    if (data.byteLength > DRIVE_MAX_BYTES) throw new DriveError(413);
    const boundary = `pickle-${randomBytes(12).toString('hex')}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\ncontent-type: ${mime}\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    const res = await call(`/upload/drive/v3/files${path}?uploadType=multipart&fields=${FIELDS}`, { method, headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body, signal: AbortSignal.timeout(body.byteLength > 1024 * 1024 ? LARGE_TIMEOUT_MS : TIMEOUT_MS) });
    return (await res.json()) as DriveFile;
  };
  return {
    search: (words: string) => list(words ? `(name contains ${quote(words)} or fullText contains ${quote(words)})` : `modifiedTime > '1970-01-01T00:00:00'`),
    /** 그 일로 이미 쓴 파일. */
    done: async (op: string): Promise<DriveFile | undefined> => (await list(`appProperties has { key='pickleOp' and value=${quote(op)} }`))[0],
    meta: async (id: string): Promise<DriveFile> => (await (await call(`/drive/v3/files/${encodeURIComponent(id)}?fields=${FIELDS}`)).json()) as DriveFile,
    async download(f: DriveFile): Promise<Uint8Array> {
      if (Number(f.size ?? 0) > DRIVE_MAX_BYTES) throw new DriveError(413);
      const out = EXPORTS[f.mimeType];
      const path = `/drive/v3/files/${encodeURIComponent(f.id)}`;
      const data = new Uint8Array(await (await call(out ? `${path}/export?mimeType=${encodeURIComponent(out.mime)}` : `${path}?alt=media`)).arrayBuffer());
      if (data.byteLength > DRIVE_MAX_BYTES) throw new DriveError(413);
      return data;
    },
    create: (name: string, mime: string, data: Uint8Array, op: string) => write('POST', '', { name, appProperties: { pickleOp: op } }, mime, data),
    /** 덮어쓰기 전의 판이 기한 뒤에도 지워지지 않게 한다. */
    async keepRevision(id: string, revisionId: string): Promise<void> {
      await call(`/drive/v3/files/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keepForever: true }) });
    },
    /** 고친 사본. `mimeType` 이 드라이브 문서면 올린 내용을 그 형식으로 바꾼다. */
    copy: (name: string, mimeType: string, mime: string, data: Uint8Array, op: string) => write('POST', '', { name, mimeType, appProperties: { pickleOp: op } }, mime, data),
    update: (id: string, mime: string, data: Uint8Array, op: string) => write('PATCH', `/${encodeURIComponent(id)}`, { appProperties: { pickleOp: op } }, mime, data),
  };
}
