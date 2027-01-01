// `FileExtractor` 의 여섯 일과 문서 만들기·고치기. 남기는 것 없이 결과만 돌려준다.
import { capped, documentText, kindOf, type Kind } from './documents.js';
import { ExtractFailure } from './error.js';
import { pdfPageCount, pdfPages, pdfText, toJpeg } from './tools.js';
import { inflate, listZip, readZip } from './zip.js';

export const OPS = ['probe', 'text', 'list', 'entry', 'pages', 'image', 'make', 'edit'] as const;
export type Op = (typeof OPS)[number];

export interface OpRequest {
  op: Op;
  name: string;
  bytes: Uint8Array;
  offset?: number;
  limit?: number;
  n?: number;
  from?: number;
  to?: number;
}

export type OpResult = { json: unknown } | { bytes: Uint8Array };

const positive = (v: number | undefined): number => {
  if (v === undefined || !Number.isInteger(v) || v < 1) throw new ExtractFailure('unsupported');
  return v;
};

async function probe(bytes: Uint8Array, name: string) {
  try {
    const kind: Kind = kindOf(bytes, name);
    if (kind === 'pdf') return { kind, pages: await pdfPageCount(bytes), encrypted: false };
    if (kind === 'zip') {
      // 열기 전에 한도·경로·암호를 본다.
      listZip(readZip(bytes));
      return { kind, encrypted: false };
    }
    return { kind: kind === 'other' ? 'other' : 'text', encrypted: false };
  } catch (e) {
    if (e instanceof ExtractFailure && e.code === 'encrypted') return { kind: 'other', encrypted: true };
    throw e;
  }
}

export async function runOp(r: OpRequest): Promise<OpResult> {
  switch (r.op) {
    case 'probe':
      return { json: await probe(r.bytes, r.name) };
    case 'text': {
      const kind = kindOf(r.bytes, r.name);
      const all = kind === 'pdf' ? capped(await pdfText(r.bytes)) : documentText(kind, r.bytes);
      const from = r.offset ?? 0;
      const to = from + positive(r.limit);
      return { json: { text: all.slice(from, to), ...(to < all.length ? { next: to } : {}) } };
    }
    case 'list':
      return { json: listZip(readZip(r.bytes)) };
    case 'entry': {
      const entry = readZip(r.bytes)[positive(r.n) - 1];
      if (!entry) throw new ExtractFailure('unsupported');
      return { bytes: inflate(entry, Number.MAX_SAFE_INTEGER) };
    }
    case 'pages':
      return { bytes: await pdfPages(r.bytes, positive(r.from), positive(r.to)) };
    case 'image':
      return { bytes: await toJpeg(r.bytes) };
    case 'make':
      // 만들기 라이브러리는 만들 때만 읽는다.
      return { bytes: await (await import('./make/index.js')).makeDocument(r.bytes) };
    case 'edit': {
      let body: { file?: unknown; edits?: unknown };
      try {
        body = JSON.parse(new TextDecoder().decode(r.bytes)) as typeof body;
      } catch {
        throw new ExtractFailure('unsupported');
      }
      if (typeof body?.file !== 'string') throw new ExtractFailure('unsupported');
      const out = (await import('./edit.js')).editDocument(new Uint8Array(Buffer.from(body.file, 'base64')), body.edits);
      return out instanceof Uint8Array ? { bytes: out } : { json: out };
    }
  }
}
