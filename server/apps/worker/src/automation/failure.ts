// 연결의 메일·일정을 읽지 못했을 때(명세 11 §7·§13).
import { ConnectionClosed } from '@pickle/core/connect/google.js';
import { GoogleApiError } from '../connect/gmail.js';
import { ImapError } from '@pickle/core/connect/imap.js';
import type { AutomationRow, Checked, CheckResult } from '@pickle/core/base/automationContract.js';
import { forgetSecret } from './secrets.js';

const BACKOFF_MS = { first: 5 * 60_000, max: 60 * 60_000 };

/** 이번에는 보지 못했다. */
export const untouched = (automations: AutomationRow[], more: Partial<Checked> = {}): Checked[] => automations.map((a) => ({ automationId: a.id, signals: [], notChecked: true, ...more }));

/**
 * 서비스가 물러나라고 하면 잇따른 수([refused])만큼 늘려 다음에 본다. 접근이 꺼졌으면 기다린다.
 * 그 밖의 실패는 던져서 위치를 두고 다음 간격에 다시 한다.
 */
export function readFailed(e: unknown, o: { connectionId: string; automations: AutomationRow[]; now: Date; refused: number; saveRefused: (refused: number) => CheckResult['commit'] }): CheckResult {
  if (e instanceof ConnectionClosed) {
    if (e.reason === 'locked') return { automations: untouched(o.automations, { waiting: 'access' }) };
    // 다시 연결·끊기는 연결 쪽이 알린다.
    if (e.reason !== 'error') return { automations: [] };
    throw e;
  }
  // 거절당한 token 은 버리고 다음에 새로 연다.
  if (e instanceof GoogleApiError && e.status === 401) forgetSecret(o.connectionId);
  const backOff = (e instanceof GoogleApiError && (e.status === 403 || e.status === 429)) || (e instanceof ImapError && e.code === 'unreachable');
  if (!backOff) throw e;
  const refused = o.refused + 1;
  const wait = Math.min(BACKOFF_MS.first * 2 ** refused, BACKOFF_MS.max);
  return { automations: untouched(o.automations, { nextCheckAt: new Date(o.now.getTime() + wait) }), commit: o.saveRefused(refused) };
}
