// 기억 후보 거르기와 저장(명세 06 §6 「기억」). 후보는 읽는 모델의 답이라 믿지 않는 입력이다.
import { createHash } from 'node:crypto';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { memories, memorySources, type Db } from '@pickle/db';
import { CONTACT_LEVELS, categoryMinLevel, FACT_CATEGORIES, isSecretFact, UPCOMING_KEEP_MS, UNSEEN, type FactCategory } from '@pickle/protocol';
import { stripLinks } from '@pickle/core/connect/mask.js';

export const MEMORY_KINDS = ['person', 'interest', 'routine', 'upcoming', 'work', 'place'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_TEXT_MAX = 60;
export const MEMORY_MAX = 100;
const CANDIDATES_MAX = 15;

export interface Candidate {
  kind: MemoryKind;
  text: string;
  expiresAt: Date | null;
  /** 상대에게 말할 단계를 정하는 분류(명세 18 §8). 없으면 상대에게 말하지 않는다. */
  category?: FactCategory;
  /** 「이미 아는 것」의 번호(1부터). 그 기억에 합친다. */
  same?: number;
}

const ADDRESS = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
/** 전화번호·계좌 꼴과 긴 숫자. */
const DIGITS = /\d[\d -]{5,}\d|\d{5,}/;
const PRIVATE = /진료|처방|진단|검진|병원|수술|우울|연봉|급여|월급|대출|잔액|빚|신용\s*등급|종교|교회|성당|사찰|정당|지지|성생활|임신|성적\s*지향/;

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
    const category = FACT_CATEGORIES.find((x) => x === c.category);
    out.push({ kind: c.kind as MemoryKind, text, expiresAt, ...(category ? { category } : {}), ...(same ? { same } : {}) });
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
  source: 'gmail' | 'outlook' | 'naver' | 'calendar';
  candidates: Candidate[];
  /** 읽는 모델에 「이미 아는 것」으로 보여 준 기억 id(번호 순서). */
  shown: string[];
  now: Date;
}

const narrowness = (c: string) => CONTACT_LEVELS.indexOf(categoryMinLevel(c as FactCategory));

/** 이 기억을 본 연결을 남긴다. 상대에게 말할지는 본 연결 가운데 좁은 설정을 따른다(명세 18 §8). */
async function sawFrom(tx: Tx, memoryId: string, connectionIds: Array<string | null>): Promise<void> {
  const ids = [...new Set(connectionIds.filter((c): c is string => c !== null))];
  if (ids.length > 0) await tx.insert(memorySources).values(ids.map((connectionId) => ({ memoryId, connectionId }))).onConflictDoNothing();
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
      if (!hit.deletedAt) {
        // 분류 없는 옛 줄에는 매기지 않는다. 있으면 더 좁은 것을 따른다.
        const category = c.category && hit.category && narrowness(c.category) > narrowness(hit.category) ? c.category : hit.category;
        await tx.update(memories).set({ ...seen, category, ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}) }).where(eq(memories.id, hit.id));
        await sawFrom(tx, hit.id, [hit.connectionId, o.connectionId]);
        byHash.set(hash, { ...hit, ...seen, category });
      }
      continue;
    }
    const target = c.same ? byId.get(o.shown[c.same - 1] ?? '') : undefined;
    const values = { ...seen, kind: c.kind, text: c.text, textHash: hash, expiresAt: c.expiresAt };
    // 글이 바뀌면 새 행이다. 옛 글을 보고 누른 「맞아요」가 새 글을 확인하지 않는다.
    const replaced = target && !target.deletedAt ? target : undefined;
    const before = replaced ? [replaced.connectionId, ...(await tx.select().from(memorySources).where(eq(memorySources.memoryId, replaced.id))).map((s) => s.connectionId)] : [];
    // 글을 합치면 앞 글의 분류도 남는다. 앞 글에 분류가 없으면 매기지 않는다.
    const category = !replaced ? c.category : c.category && replaced.category ? (narrowness(replaced.category) > narrowness(c.category) ? replaced.category : c.category) : null;
    if (replaced) {
      await tx.delete(memories).where(eq(memories.id, replaced.id));
      byHash.delete(replaced.textHash);
      byId.delete(replaced.id);
    }
    const [made] = await tx.insert(memories).values({ userId: o.userId, ...values, category: category ?? null, observedAt: replaced?.observedAt ?? o.now }).returning();
    await sawFrom(tx, made!.id, [...before, o.connectionId]);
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
