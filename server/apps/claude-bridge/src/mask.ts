import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 로그인한 계정의 이메일은 답에 싣지 않는다. */
export const MASKED = '[이메일]';

/** 이 HOME 에 로그인한 계정의 이메일. 로그인 정보가 없으면 null. */
export function accountEmail(home: string): string | null {
  try {
    const email = (JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')) as { oauthAccount?: { emailAddress?: unknown } }).oauthAccount?.emailAddress;
    return typeof email === 'string' && email ? email : null;
  } catch {
    return null;
  }
}

/** 조각으로 오는 글에서 `secret` 을 지운다. 조각 끝이 `secret` 의 앞부분이면 다음 조각까지 붙든다. */
export function masker(secret: string) {
  const needle = secret.toLowerCase();
  const pattern = new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const mask = (text: string) => text.replace(pattern, MASKED);
  let held = '';
  return {
    mask,
    push(chunk: string): string {
      const text = mask(held + chunk);
      let n = Math.min(needle.length - 1, text.length);
      while (n > 0 && !needle.startsWith(text.slice(-n).toLowerCase())) n -= 1;
      held = text.slice(text.length - n);
      return text.slice(0, text.length - n);
    },
    /** 블록이 끝났다. 붙든 글을 돌려준다. */
    flush(): string {
      const rest = held;
      held = '';
      return rest;
    },
  };
}
