// 로그인 페이지가 이미 받아 둔 파비콘(명세 20 §2). 브라우저 캐시에서만 읽고 바깥 요청을 만들지 않는다.
// 풀어서 다시 그리는 것도 작업 컴퓨터의 브라우저가 한다(바깥에서 온 그림을 worker 가 풀지 않는다).
import type { Page } from 'playwright-core';

const LIMITS = { source: 64 * 1024, side: 512, icon: 16 * 1024, out: 64 };

/** 64×64 PNG(base64). 캐시에 없거나 다른 출처거나 한도를 넘거나 PNG·JPEG·WebP 가 아니면 `null`. */
export async function cachedFavicon(page: Page, host: string): Promise<string | null> {
  if (new URL(page.url()).hostname !== host) return null;
  return page.evaluate(async (limits) => {
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon" i]')].map((l) => l.href);
    for (const url of [...links, new URL('/favicon.ico', location.href).href]) {
      try {
        // `only-if-cached` 는 캐시에 없으면 실패할 뿐 요청을 보내지 않는다(같은 출처만).
        const res = await fetch(url, { cache: 'only-if-cached', mode: 'same-origin' });
        if (!res.ok) continue;
        const source = await res.blob();
        if (source.size > limits.source) continue;
        const head = new Uint8Array(await source.slice(0, 12).arrayBuffer());
        const text = String.fromCharCode(...head);
        const type = text.startsWith('\x89PNG') ? 'image/png' : text.startsWith('\xff\xd8\xff') ? 'image/jpeg' : text.startsWith('RIFF') && text.slice(8) === 'WEBP' ? 'image/webp' : null;
        if (!type) continue;
        const bitmap = await createImageBitmap(new Blob([source], { type }));
        if (bitmap.width > limits.side || bitmap.height > limits.side) continue;
        const canvas = new OffscreenCanvas(limits.out, limits.out);
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, limits.out, limits.out);
        const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
        if (png.length > limits.icon) continue;
        return btoa(String.fromCharCode(...png));
      } catch {
        // 다음 후보를 본다.
      }
    }
    return null;
  }, LIMITS);
}
