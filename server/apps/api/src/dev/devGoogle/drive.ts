// 가짜 Drive(명세 21 §16.35): 찾기·받기·올리기·덮어쓰기. 파일은 계정마다 프로세스 메모리에만 있다.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DevGoogleHandler } from './index.js';
import { devGoogleAccount } from './oauth.js';

interface DevFile {
  id: string;
  name: string;
  mimeType: string;
  data: Buffer;
  modifiedTime: string;
  appProperties?: Record<string, string>;
  headRevisionId?: string;
  revisions?: Array<{ id: string; data: Buffer; keepForever: boolean }>;
}

const drives = new Map<string, DevFile[]>();
let seq = 0;

export function devDrive(account: string): DevFile[] {
  let files = drives.get(account);
  if (!files) drives.set(account, (files = [{ id: 'd1', name: '회의 메모.txt', mimeType: 'text/plain', data: Buffer.from('다음 주 수요일 회의 안건: 예산'), modifiedTime: new Date().toISOString(), headRevisionId: 'r1' }]));
  return files;
}

const json = (res: ServerResponse, status: number, body: object) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
const wire = (f: DevFile) => ({ ...f, data: undefined, revisions: undefined, size: String(f.data.byteLength) });

async function parts(req: IncomingMessage): Promise<{ meta: Partial<DevFile>; mime: string; data: Buffer }> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  const boundary = Buffer.from(`--${/boundary=(\S+)/.exec(req.headers['content-type'] ?? '')?.[1]}`);
  const second = body.indexOf(boundary, boundary.length);
  const end = body.lastIndexOf(boundary);
  const split = (from: number, to: number) => {
    const head = body.indexOf('\r\n\r\n', from);
    return { head: body.subarray(from, head).toString(), data: body.subarray(head + 4, to - 2) };
  };
  const media = split(second, end);
  return { meta: JSON.parse(split(0, second).data.toString()) as Partial<DevFile>, mime: /content-type: (.+)/.exec(media.head)![1]!.trim(), data: Buffer.from(media.data) };
}

export const handleDrive: DevGoogleHandler = async (req, res, url) => {
  const revision = /^\/drive\/v3\/files\/([^/]+)\/revisions\/([^/]+)$/.exec(url.pathname);
  if (revision && req.method === 'PATCH') {
    const account = devGoogleAccount(req);
    const file = account && devDrive(account.email).find((f) => f.id === revision[1]);
    if (!file || revision[2] !== file.headRevisionId) return json(res, 404, { error: { code: 404 } }), true;
    (file.revisions ??= []).push({ id: revision[2]!, data: file.data, keepForever: true });
    return json(res, 200, { id: revision[2], keepForever: true }), true;
  }
  const upload = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(url.pathname);
  const read = /^\/drive\/v3\/files(?:\/([^/]+?))?(\/export)?$/.exec(url.pathname);
  if (!upload && !read) return false;
  const account = devGoogleAccount(req);
  if (!account) return json(res, 401, { error: { code: 401 } }), true;
  if (!account.scopes.includes('https://www.googleapis.com/auth/drive')) return json(res, 403, { error: { code: 403 } }), true;
  const files = devDrive(account.email);
  const id = (upload ?? read)![1];
  const found = files.find((f) => f.id === id);
  if (id && !found) return json(res, 404, { error: { code: 404 } }), true;
  if (upload) {
    const { meta, mime, data } = await parts(req);
    const file = found ?? { id: `d-new-${++seq}`, name: meta.name!, mimeType: mime, data, modifiedTime: '' };
    Object.assign(file, { data, appProperties: meta.appProperties, modifiedTime: new Date(Date.now() + ++seq).toISOString(), headRevisionId: `r${++seq}` });
    if (!found && meta.mimeType) file.mimeType = meta.mimeType;
    if (!found) files.push(file);
    return json(res, 200, wire(file)), true;
  }
  if (found) {
    if (read![2] || url.searchParams.get('alt') === 'media') res.writeHead(200, { 'content-type': found.mimeType }).end(found.data);
    else json(res, 200, wire(found));
    return true;
  }
  // `q` 는 우리 클라이언트가 보내는 꼴만 안다.
  const q = url.searchParams.get('q') ?? '';
  const words = /name contains '((?:\\.|[^'])*)'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1');
  const op = /key='pickleOp' and value='([^']*)'/.exec(q)?.[1];
  const hit = files.filter((f) => (op ? f.appProperties?.pickleOp === op : !words || f.name.includes(words) || f.data.includes(words)));
  return json(res, 200, { files: hit.map(wire) }), true;
};
