/**
 * 부탁 작업의 관문과 주 대화에 남는 기록(명세 05 §8). 자율 수준과 상관없이, 사이트에 무언가 보내는 누름은
 * 허락 카드의 승인 단추로 지금 호스트에서 얻은 승인이 있어야 실행한다.
 */
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { permissionRequests, tasks, type Db } from '@pickle/db';
import { declinesOption, type TaskCardState } from '@pickle/events';
import { lineOfRef, pressesPayButton } from '../purchase/purchase.js';
import { TASK_STATUS_TEXT, notDoneText } from '../base/texts.js';

export const PEER_BLOCKED_TEXT = '실행하지 않았다. 이 일은 누르거나 보내기 전에 허락이 필요하다. 누를 것이 보이는 페이지를 연 채로 ask_permission 을 불러 승인을 받은 뒤에 누른다. 결제·삭제·해지·탈퇴·송금·이체는 누를 때마다 새로 승인받는다.';

/** 누르기만 해서는 무언가 보내지 않는 것. 그 밖(단추·모르는 요소)은 승인이 있어야 누른다. */
const HARMLESS = /^-?\s*(?:link|radio|checkbox|switch|tab|combobox|option|textbox)\b/;
const PICKS = /^-?\s*(?:radio|checkbox|switch|tab|combobox|option|textbox)\b/;
const DESTRUCTIVE = /삭제|해지|탈퇴|송금|이체/;

/** `free` 는 그냥, `needs` 는 지금 호스트의 승인, `spends` 는 쓰지 않은 승인 하나를 써서 누른다. */
export function peerPress(tool: string, input: unknown, seen: unknown): 'free' | 'needs' | 'spends' {
  const i = (input ?? {}) as { ref?: unknown; submit?: unknown; text?: unknown };
  // 내려받기도 그 요소를 누른다.
  const click = tool === 'browser_click' || tool === 'browser_download';
  const submits = tool === 'browser_type' && (!!i.submit || (typeof i.text === 'string' && i.text.includes('\n')));
  if (!click && !submits) return 'free';
  const line = typeof i.ref === 'string' ? lineOfRef(seen, i.ref) : null;
  if (line !== null && !PICKS.test(line) && DESTRUCTIVE.test(line)) return 'spends';
  if (click && pressesPayButton(input, seen)) return 'spends';
  return click && line !== null && HARMLESS.test(line) ? 'free' : 'needs';
}

/**
 * 이 누름을 실행해도 되는가. `spends` 면 **하기 전에** 승인 하나를 쓴 것으로 적는다.
 * 사용자가 바꿔 말했거나([after]) 화면을 넘겨받기 전의 승인은 세지 않는다.
 */
export async function allowPeerPress(db: Db, o: { taskId: string; press: 'needs' | 'spends'; host: string; askedHosts: Record<string, string>; after: Date | null; at: Date }): Promise<boolean> {
  if (!o.host) return false;
  const rows = await db.select().from(permissionRequests).where(and(eq(permissionRequests.taskId, o.taskId), eq(permissionRequests.status, 'answered'))).orderBy(desc(permissionRequests.answeredAt));
  for (const r of rows) {
    if (r.kind === 'takeover') {
      if (r.takeover?.openedAt) return false;
      continue;
    }
    if (o.after && (!r.answeredAt || r.answeredAt <= o.after)) return false;
    if (r.kind !== 'permission' || r.answeredBy !== 'button' || !r.optionId || declinesOption(r.options, r.optionId)) continue;
    if (o.askedHosts[r.callId] !== o.host) continue;
    if (o.press === 'needs') return true;
    if (r.spentAt) continue;
    const spent = await db.update(permissionRequests).set({ spentAt: o.at }).where(and(eq(permissionRequests.id, r.id), isNull(permissionRequests.spentAt))).returning({ id: permissionRequests.id });
    if (spent.length > 0) return true;
  }
  return false;
}

export const hostOfUrl = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

/** 주 대화·프롬프트에 남는 부탁 작업의 상태 글. */
export const peerStatusText = (status: string, card: Pick<TaskCardState, 'declined' | 'unable' | 'declinedText'> | null): string =>
  status === 'succeeded' && card?.declined ? notDoneText(card.unable, card.declinedText) : (TASK_STATUS_TEXT[status] ?? status);

/** 주 대화에 남는 유일한 한 줄. 제목은 서버가 지은 「{별명}님 부탁」이다. */
export const peerRecordText = (title: string, status: string, card: Pick<TaskCardState, 'declined' | 'unable' | 'declinedText'> | null): string => `[기록] ${title}: ${peerStatusText(status, card)}`;

/** 이 사용자의 부탁 작업들(주 대화에서 그 글을 걸러 내는 곳이 쓴다). */
export async function peerTasksOf(db: Db, userId: string): Promise<Array<{ id: string; title: string | null; messageId: string | null }>> {
  return db.select({ id: tasks.id, title: tasks.title, messageId: tasks.messageId }).from(tasks).where(and(eq(tasks.userId, userId), isNotNull(tasks.peerErrandId)));
}
