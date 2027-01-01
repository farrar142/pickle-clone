// 초대할 사람의 주소(명세 21 §7). 사용자가 직접 친 주소이거나, 이름이면 지난 메일의 머리글에서 찾는다.
// 모델이 지은 주소와 메일 본문 속 주소는 받지 않는다.
import { and, eq } from 'drizzle-orm';
import { connections } from '@pickle/db';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { openMailSource } from './sources.js';

const ADDRESS = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const CANDIDATES_MAX = 5;
const SEARCH_LIMIT = 30;

export type Resolved =
  /** 각 칸이 고를 수 있는 주소들이다. 칸 하나만 여럿일 수 있다. */
  { ok: true; choices: string[][] } | { ok: false; text: string; say?: boolean };

/** `이름 <주소>` 머리말. */
export function parseFrom(from: string): { name: string; address: string } | null {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  const address = (m ? m[2]! : from).trim().toLowerCase();
  return ADDRESS.test(address) ? { name: m ? m[1]!.trim() : '', address } : null;
}

async function lookUpName(deps: FeatureDeps, userId: string, name: string): Promise<string[]> {
  const rows = await deps.db
    .select({ id: connections.id })
    .from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.status, 'connected'), eq(connections.mailOn, true)));
  const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  const found = new Set<string>();
  for (const { id } of rows) {
    try {
      const source = await openMailSource(deps, { userId, connectionId: id, context: '받는 사람 찾기' });
      try {
        const match = (header: string) => {
          const who = parseFrom(header);
          if (who && squash(who.name).includes(squash(name))) found.add(who.address);
        };
        for (const mail of await source.summaries(await source.list({ box: 'inbox', text: name, limit: SEARCH_LIMIT }))) match(mail.from);
        // 내가 보내기만 한 사람은 보낸 메일의 받는 사람에 있다.
        for (const id of await source.list({ box: 'sent', text: name, limit: CANDIDATES_MAX })) {
          const headers = await source.headers?.(id);
          for (const part of headers?.to.match(/(?:"(?:[^"\\]|\\.)*"|[^,])+/g) ?? []) match(part);
        }
      } finally {
        await source.close();
      }
    } catch (e) {
      console.warn('[worker] 받는 사람 찾기 실패', { error: (e as Error).name });
    }
  }
  return [...found].slice(0, CANDIDATES_MAX);
}

export const attendeeList = (input: unknown): string[] => {
  const v = (input as { attendees?: unknown } | null)?.attendees;
  return Array.isArray(v) ? [...new Set(v.filter((a): a is string => typeof a === 'string').map((a) => a.trim()).filter(Boolean))].slice(0, 20) : [];
};

/** [field] 는 거절 글에 적는 칸 이름이다. */
export async function resolveAttendees(deps: FeatureDeps, userId: string, wanted: string[], said: string[], field = 'attendees'): Promise<Resolved> {
  const spoken = said.join('\n').toLowerCase();
  // 친 주소는 통째로 같아야 한다(다른 주소의 일부는 받지 않는다). 뒤에 붙은 조사는 주소가 아니다.
  const typed = new Set(spoken.match(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/g) ?? []);
  const choices: string[][] = [];
  for (const item of wanted) {
    if (item.includes('@')) {
      if (!ADDRESS.test(item) || !typed.has(item.toLowerCase())) return { ok: false, text: `사용자가 직접 친 주소만 ${field} 에 넣는다. 주소가 없으면 이름을 넣거나 사용자에게 묻는다.` };
      choices.push([item.toLowerCase()]);
      continue;
    }
    if (!spoken.includes(item.toLowerCase())) return { ok: false, text: `${field} 의 이름은 사용자가 말한 그대로 넣는다.` };
    const found = await lookUpName(deps, userId, item);
    if (found.length === 0) return { ok: false, text: `${item} 님의 메일 주소를 찾지 못했어요. 주소를 직접 적어 주세요.`, say: true };
    choices.push(found);
  }
  if (choices.filter((c) => c.length > 1).length > 1) return { ok: false, text: '주소가 여러 개인 사람이 둘 넘게 있어요. 주소를 직접 적어 주세요.', say: true };
  return { ok: true, choices };
}

/** 여러 주소가 있는 칸만 갈라 카드 하나에 하나씩. */
export function variants(choices: string[][]): string[][] {
  const at = choices.findIndex((c) => c.length > 1);
  if (at < 0) return [choices.map((c) => c[0]!)];
  return choices[at]!.map((address) => choices.map((c, i) => (i === at ? address : c[0]!)));
}
