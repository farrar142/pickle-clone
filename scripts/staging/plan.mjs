// 확인 항목의 번호와 쓰는 사용자, `STAGING_ONLY`(check.mjs).
import { users as admin } from './admin.mjs';
import { users as documents } from './documents.mjs';
import { users as look } from './look.mjs';
import { users as mcp } from './mcp.mjs';
import { users as mcpUser } from './mcpUser.mjs';
import { users as peerShare } from './peerShare.mjs';
import { users as rewind } from './rewind.mjs';

/** 항목이 초대 코드로 가입하는 사용자. 18 의 남는 계정과 26 의 시험 계정 하나는 실행마다 새 이름이라 따로 센다. */
const USERS = {
  1: ['order'],
  2: ['own-way'],
  3: ['late'],
  4: ['pay', 'pay-2', 'pay-other', 'pay-other-2'],
  5: ['totp', 'sms'],
  7: ['takeover'],
  8: ['peer-a', 'peer-b', 'peer-c', 'peer-d', 'peer-e'],
  9: ['connect'],
  10: ['pro-a', 'pro-b', 'pro-c', 'pro-d'],
  11: ['call'],
  12: ['call'],
  13: ['pc'],
  14: ['auto', 'auto-mail', 'auto-web', 'auto-computer'],
  15: ['transfer'],
  17: ['attach'],
  19: documents,
  20: rewind,
  21: mcp,
  22: peerShare,
  23: look,
  24: mcpUser,
  25: ['attach'],
  26: admin,
};

/** 이번 실행의 사용자. `wants(번호)` 는 돌릴 항목인가. */
export function usersFor({ wants = () => true, live, fps }) {
  if (fps) return wants(7) ? ['takeover', 'takeover-busy'] : [];
  const numbers = Object.keys(USERS).map(Number).filter((n) => wants(n) && (n !== 7 || live));
  return [...new Set(numbers.flatMap((n) => USERS[n]))];
}

/** `STAGING_ONLY=7,18` 의 번호. 비었으면 null(전체). */
export function onlyOf(value) {
  if (!value?.trim()) return null;
  return new Set(value.split(',').map((s) => s.trim()).filter(Boolean).map(Number));
}

/**
 * 마지막 줄. `ran` 은 돌린 항목 번호. 번호를 골랐는데 하나도 안 돌았으면 실패다.
 * @param {{ only: Set<number> | null, value?: string, ran: Set<number>, failed: boolean, seconds: string }} o
 */
export function lastLine({ only, value, ran, failed, seconds }) {
  if (!only) return { failed, line: `${failed ? '안 됨' : '됨'}: 모두 ${seconds}초` };
  const partial = `전체를 돌리지 않았다(STAGING_ONLY=${value})`;
  if (!ran.size) return { failed: true, line: `안 됨: 맞는 항목이 없다 — ${partial}` };
  const missed = [...only].filter((n) => !ran.has(n));
  return { failed, line: `${failed ? '안 됨' : '됨'}: ${[...ran].sort((a, b) => a - b).join(',')}번만 ${seconds}초 — ${partial}${missed.length ? ` · 안 돈 번호 ${missed.join(',')}` : ''}` };
}
