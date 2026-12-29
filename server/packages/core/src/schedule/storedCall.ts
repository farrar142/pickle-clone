// 정한 때의 전화에 예약이 들고 있는 값(명세 07 §8 「정한 때의 전화」). 예약 쪽과 전화 쪽이 함께 읽는다.
import { eq, sql } from 'drizzle-orm';
import { schedules, type Db } from '@pickle/db';

export interface StoredCall {
  /** 만들 때의 지시. 앱에서 지시를 고치면 어긋나 더는 이 값으로 걸지 않는다. */
  said: string;
  practice: boolean;
  /** 카드에 붙는 값. 연습과 실제의 꼴이 다르다. */
  values: Record<string, unknown>;
  /** 실제 전화: 사용자가 적어 준 번호. */
  number?: string;
  /** 실제 전화: 번호를 옮겨 올 지난 전화. */
  previous?: string;
  /** 번호 연락처의 사람. 번호는 두지 않고 때가 되면 다시 읽는다(명세 15 §6.3). */
  phonebook?: { id: string; index: number };
}

export function storedCallOf(s: { kind: string; target: unknown; instruction: string }): StoredCall | null {
  const call = s.kind === 'task' ? (s.target as { call?: StoredCall } | null)?.call : undefined;
  return call && call.said === s.instruction ? call : null;
}

export const unusableCallText = (title: string): string => `이 예약으로는 전화를 걸 수 없어요: 「${title}」. 전화는 다시 부탁해 주세요`;

/** 한 번짜리 전화 예약은 때가 지나면 값(적어 준 번호)을 남기지 않는다. */
export async function forgetCall(db: Db, scheduleId: string): Promise<void> {
  await db.update(schedules).set({ target: sql`nullif(${schedules.target} - 'call', '{}'::jsonb)` }).where(eq(schedules.id, scheduleId));
}
