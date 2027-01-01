import { isOneTimeUrl } from '@pickle/core/base/links.js';
import { guardedFetch, McpBlocked, type GuardOptions } from '@pickle/core/mcp/fetch.js';

export interface LinkPreviewBody {
  title: string | null;
  description: string | null;
  /** 그림 바이트(base64). 앱이 바깥 주소에 직접 닿지 않게 서버가 받아 담는다. */
  image: string | null;
}

export type PreviewFetch = (url: string, kind: 'page' | 'image') => Promise<Response>;

/** 옮겨 가는 주소까지 같은 검사를 한다. 쿠키·계정 정보는 싣지 않는다. */
export function previewFetcher(options: GuardOptions): PreviewFetch {
  return (url, kind) =>
    guardedFetch({
      ...options,
      check: (at) => {
        if (at.username || at.password) throw new McpBlocked('redirect');
        if (kind === 'page' && isOneTimeUrl(at)) throw new McpBlocked('redirect');
      },
    })(url);
}

export const NO_PREVIEW: LinkPreviewBody = { title: null, description: null, image: null };
const MAX_PAGE = 512 * 1024;
const MAX_IMAGE = 1024 * 1024;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 300;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const typeOf = (res: Response) => (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();

/** 앞에서 `max` 바이트까지만 읽는다. `whole` 이면 넘는 것은 버린다. */
async function read(res: Response, max: number, whole: boolean): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  if (!reader) return null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > max) {
        if (whole) return null;
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const unescape = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name.toLowerCase()] ?? all;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

const clean = (s: string | undefined, max: number): string | null => unescape(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;

function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of tag.matchAll(/(?<![a-zA-Z:_-])([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) found.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
  return found;
}

export function pageMeta(html: string): { title: string | null; description: string | null; image: string | null } {
  const meta = new Map<string, string>();
  for (const [tag] of html.matchAll(/<meta\b[^<>]*>/gi)) {
    const a = attributes(tag);
    const key = (a.get('property') ?? a.get('name'))?.toLowerCase();
    const content = a.get('content');
    if (key && content && !meta.has(key)) meta.set(key, content);
  }
  return {
    title: clean(meta.get('og:title') ?? /<title[^<>]*>([^<]*)/i.exec(html)?.[1], MAX_TITLE),
    description: clean(meta.get('og:description') ?? meta.get('description'), MAX_DESCRIPTION),
    image: clean(meta.get('og:image'), 2048),
  };
}

function decode(bytes: Buffer, header: string): string {
  const label = /charset\s*=\s*"?([\w-]+)/i.exec(header)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

async function image(url: URL, fetch: PreviewFetch): Promise<string | null> {
  try {
    const res = await fetch(url.href, 'image');
    if (!res.ok || !IMAGE_TYPES.has(typeOf(res))) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return (await read(res, MAX_IMAGE, true))?.toString('base64') ?? null;
  } catch {
    return null;
  }
}

/** 못 받거나 막힌 주소는 빈 미리보기다. 까닭은 알리지 않는다. */
export async function readPreview(raw: string, fetch: PreviewFetch): Promise<LinkPreviewBody> {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || isOneTimeUrl(url)) return NO_PREVIEW;
    const res = await fetch(url.href, 'page');
    if (!res.ok || typeOf(res) !== 'text/html') {
      await res.body?.cancel().catch(() => {});
      return NO_PREVIEW;
    }
    const bytes = await read(res, MAX_PAGE, false);
    if (!bytes) return NO_PREVIEW;
    const meta = pageMeta(decode(bytes, res.headers.get('content-type') ?? ''));
    const picture = meta.image ? await image(new URL(meta.image, res.url || url), fetch) : null;
    return { title: meta.title, description: meta.description, image: picture };
  } catch {
    return NO_PREVIEW;
  }
}
