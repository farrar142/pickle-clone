// 기억 후보 거르기와 저장(명세 06 §6 「기억」). 후보는 읽는 모델의 답이라 믿지 않는 입력이다.
import { createHash } from 'node:crypto';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { memories, type Db } from '@pickle/db';
import { isSecretFact, UPCOMING_KEEP_MS } from '@pickle/protocol';
import { stripLinks } from './mask.js';

export const MEMORY_KINDS = ['person', 'interest', 'routine', 'upcoming', 'work', 'place'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_TEXT_MAX = 60;
export const MEMORY_MAX = 100;
const CANDIDATES_MAX = 15;

export interface Candidate {
  kind: MemoryKind;
  text: string;
  expiresAt: Date | null;
  /** 「이미 아는 것」의 번호(1부터). 그 기억에 합친다. */
  same?: number;
}

const ADDRESS = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
/** 전화번호·계좌 꼴과 긴 숫자. */
const DIGITS = /\d[\d -]{5,}\d|\d{5,}/;
const PRIVATE = /진료|처방|진단|검진|병원|수술|우울|연봉|급여|월급|대출|잔액|빚|신용\s*등급|종교|교회|성당|사찰|정당|지지|성생활|임신|성적\s*지향/;

/** 화면에 안 보이는 글자(제어·서식·무시되는 코드점). 모델은 읽고 사용자는 못 본다. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]/gu;

/** 사용자가 「맞아요」를 누를 때 글 전체를 본 것인가. 아니면 그 기억을 실을 때 오염으로 친다(명세 08 §10). */
export const shownWhole = (text: string): boolean => [...text].length <= MEMORY_TEXT_MAX && text.search(UNSEEN) < 0;

/** 남길 수 있는 후보만. 분류·길이·주소·링크·긴 숫자·비밀 꼴로 거른다. 긴 글은 자르지 않고 버린다. */
export function parseCandidates(reply: Record<string, unknown>, now: Date): Candidate[] | null {
  const list = reply.memories;
  if (!Array.isArray(list)) return null;
  const out: Candidate[] = [];
  for (const raw of list.slice(0, CANDIDATES_MAX)) {
    const c = (raw ?? {}) as Record<string, unknown>;
    if (!MEMORY_KINDS.includes(c.kind as MemoryKind) || typeof c.text !== 'string') continue;
    const text = c.text.replace(/\s+/g, ' ').replace(UNSEEN, '').trim();
    if ([...text].length < 2 || [...text].length > MEMORY_TEXT_MAX) continue;
    // 날짜는 다가오는 일의 글에 적힐 수 있다.
    const undated = text.replace(/\d{4}[-.]\d{1,2}[-.]\d{1,2}/g, '');
    if (stripLinks(text) !== text || ADDRESS.test(text) || DIGITS.test(undated) || PRIVATE.test(text) || isSecretFact(undated)) continue;
    let expiresAt: Date | null = null;
    if (c.kind === 'upcoming') {
      const at = typeof c.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.date) ? Date.parse(`${c.date}T00:00:00Z`) : Number.NaN;
      if (Number.isNaN(at) || at + UPCOMING_KEEP_MS <= now.getTime()) continue;
      expiresAt = new Date(at + UPCOMING_KEEP_MS);
    }
    const same = Number.isInteger(c.same) && (c.same as number) > 0 ? (c.same as number) : undefined;
    out.push({ kind: c.kind as MemoryKind, text, expiresAt, ...(same ? { same } : {}) });
  }
  return out;
}

const AUTOMATED_ADDRESS = /(no[-_.]?reply|do[-_.]?not[-_.]?reply|notification|notify|alert|newsletter|mailer-daemon)[^@]*@/i;
const AUTOMATED_NAME = /(알림|안내|뉴스레터|고객센터)["']?\s*$/;

/** 사람이 아니라 알림을 보내는 곳. */
export const isAutomatedSender = (address: string, name: string): boolean => AUTOMATED_ADDRESS.test(address) || AUTOMATED_NAME.test(name);

/**
 * 알림 발신자는 사람으로 기억하지 않고, 받기만 한 사람은 「주고받음」이라 하지 않는다.
 * 읽는 모델의 글에서 보낸이 이름으로 가려낸다.
 */
export const dropOneSided = (candidates: Candidate[], senders: { automated: string[]; receivedOnly: string[] }): Candidate[] =>
  candidates.filter((c) => c.kind !== 'person' || !(senders.automated.some((n) => c.text.includes(n)) || (c.text.includes('주고받') && senders.receivedOnly.some((n) => c.text.includes(n)))));

export const textHash = (text: string): string => createHash('sha256').update(text.replace(/\s+/g, ' ').trim().toLowerCase()).digest('hex');

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface MergeInput {
  userId: string;
  connectionId: string;
  source: 'gmail' | 'naver' | 'calendar';
  candidates: Candidate[];
  /** 읽는 모델에 「이미 아는 것」으로 보여 준 기억 id(번호 순서). */
  shown: string[];
  now: Date;
}

/**
 * 후보를 기억에 합친다. 지운 글은 다시 뽑지 않고, 합치며 글이 바뀌면 다시 「확인 전」이다.
 * 100개를 넘으면 확인 전 가운데 오래 다시 안 보인 것부터 지운다.
 */
export async function mergeMemories(tx: Tx, o: MergeInput): Promise<void> {
  if (o.candidates.length === 0) return;
  const rows = await tx.select().from(memories).where(eq(memories.userId, o.userId)).for('update');
  const byHash = new Map(rows.map((r) => [r.textHash, r]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = { source: o.source, connectionId: o.connectionId, lastSeenAt: o.now };
  for (const c of o.candidates) {
    const hash = textHash(c.text);
    const hit = byHash.get(hash);
    if (hit) {
      if (!hit.deletedAt) await tx.update(memories).set({ ...seen, ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}) }).where(eq(memories.id, hit.id));
      continue;
    }
    const target = c.same ? byId.get(o.shown[c.same - 1] ?? '') : undefined;
    const values = { ...seen, kind: c.kind, text: c.text, textHash: hash, expiresAt: c.expiresAt };
    // 글이 바뀌면 새 행이다. 옛 글을 보고 누른 「맞아요」가 새 글을 확인하지 않는다.
    const replaced = target && !target.deletedAt ? target : undefined;
    if (replaced) {
      await tx.delete(memories).where(eq(memories.id, replaced.id));
      byHash.delete(replaced.textHash);
      byId.delete(replaced.id);
    }
    const [made] = await tx.insert(memories).values({ userId: o.userId, ...values, observedAt: replaced?.observedAt ?? o.now }).returning();
    byHash.set(hash, made!);
  }
  const live = [...byHash.values()].filter((r) => !r.deletedAt);
  const excess = live.length - MEMORY_MAX;
  if (excess <= 0) return;
  const oldest = live.filter((r) => !r.confirmedAt).sort((a, b) => a.lastSeenAt.getTime() - b.lastSeenAt.getTime()).slice(0, excess);
  if (oldest.length > 0) await tx.delete(memories).where(and(eq(memories.userId, o.userId), inArray(memories.id, oldest.map((r) => r.id))));
}

/** 지난 것을 지우고, 지운 사람들을 돌려준다. */
export async function expireMemories(db: Db, now: Date): Promise<string[]> {
  const gone = await db.delete(memories).where(lt(memories.expiresAt, now)).returning({ userId: memories.userId });
  return [...new Set(gone.map((r) => r.userId))];
}
