// 켠 휴대폰에서 읽어 읽는 모델에 줄 줄로 만든다(명세 21 §16.31). 읽은 것은 저장하지 않는다.
import { and, eq } from 'drizzle-orm';
import { material } from '@pickle/agent';
import { phoneShares, type Db } from '@pickle/db';
import { askPhoneDevices, type DeviceDeps } from '@pickle/events';
import { PHONE_ITEM_LIMIT, PHONE_READ, parsePhoneItems, wallTime, type PhoneItem, type PhoneReadKind, type PhoneShareKind } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';
import { maskOutside, outsideLine } from './mask.js';

export const deviceDeps = (deps: FeatureDeps): DeviceDeps => ({ db: deps.db, redis: deps.redis, now: () => deps.now().getTime(), waitMs: deps.connect.deviceWaitMs });

export interface PhoneAsk {
  query?: string;
  /** `YYYY-MM-DD`. */
  from?: string;
  to?: string;
}

export type PhoneRead = { status: 'done'; items: PhoneItem[]; truncated: boolean } | { status: 'no_device' | 'no_answer' | 'failed' };

export async function readPhone(deps: FeatureDeps, userId: string, kind: PhoneReadKind, ask: PhoneAsk): Promise<PhoneRead> {
  const got = await askPhoneDevices(deviceDeps(deps), {
    userId,
    phoneKind: kind,
    kind: PHONE_READ,
    params: { kind, ...(ask.query ? { query: ask.query } : {}), ...(ask.from ? { from: ask.from } : {}), ...(ask.to ? { to: ask.to } : {}), limit: PHONE_ITEM_LIMIT },
    retry: true,
  });
  if (got.status !== 'done') return { status: got.status };
  const parsed = parsePhoneItems(got.result);
  return parsed ? { status: 'done', ...parsed } : { status: 'failed' };
}

export const PHONE_KIND_NAMES: Record<PhoneReadKind, string> = { reminders: '미리 알림', photos: '사진', music: '음악', steps: '걸음 수', screen_time: '스크린 타임' };

/** 날짜만 온 것은 그대로, 순간은 사용자의 시간대로 적는다. */
function phoneTime(at: string, timeZone: string): string {
  if (at.length === 10 || Number.isNaN(Date.parse(at))) return at;
  return wallTime(new Date(at), timeZone).toISOString().slice(0, 16).replace('T', ' ');
}

export const phoneLines = (kind: PhoneReadKind, items: PhoneItem[], timeZone: string): string[] =>
  items.map((i) => `- [${PHONE_KIND_NAMES[kind]}]${i.at ? ` ${phoneTime(i.at, timeZone)}` : ''} ${material(maskOutside(`${outsideLine(i.title, 200)}${i.detail ? ` · ${outsideLine(i.detail, 200)}` : ''}`))}`);

/** 주인이 「공개 범위에 따라」로 둔 휴대폰 데이터인가. */
export async function isPhoneShared(db: Db, userId: string, kind: PhoneShareKind): Promise<boolean> {
  const [row] = await db.select({ kind: phoneShares.kind }).from(phoneShares).where(and(eq(phoneShares.userId, userId), eq(phoneShares.kind, kind))).limit(1);
  return !!row;
}
