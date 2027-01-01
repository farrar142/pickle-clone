// 캘린더에 실제로 쓰는 곳과, 카드 없이 할지 정하는 곳(명세 21 §7). 카드 없이 한 일은 「되돌리기」 카드를 남긴다.
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { connections, users, type pendingActions } from '@pickle/db';
import { postMessage, requestDevice } from '@pickle/events';
import { actionModes, CALENDAR_WRITE, OAUTH_PROVIDERS, type ConnectProvider, type ActionKey, type ActionModes, type CalendarWriteParams, type CalendarWriteValues, type PendingActionState } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { openOAuth, ConnectionClosed } from '@pickle/core/connect/google.js';
import { insertCalendarCard, READONLY_TEXT, type CalendarAddPayload, type CalendarKind, type PhoneTarget } from './calendarCard.js';
import { DEVICE_NO_ANSWER_TEXT, DeviceCalendarSource, deviceDeps, sameEvent } from './deviceCalendar.js';
import { googleCalendarWriter, type GoogleChange } from './googleCalendar.js';
import { outlookCalendarWriter } from './outlook.js';
import { providerOf } from './sources.js';

export const GOOGLE_NAME = 'Google 캘린더';
export const OUTLOOK_NAME = 'Outlook 캘린더';
export const EXPIRED_TEXT = '시간이 지나 닫았어요';
export const FAILED_TEXT = '넣지 못했어요';
export const UNDONE_TEXT = '되돌렸어요';
export const UNDO_FAILED_TEXT = '되돌리지 못했어요';
export const RECREATED_TEXT = '일정을 새로 만들어 되돌렸어요';
export const CHANGED_TEXT = '그 사이에 일정이 바뀌어 그대로 두었어요';
export const UNDO_LABEL = '되돌리기';
/** 만들거나 고치거나 지우면 업체가 참석자에게 알리는 일정의 카드 줄. */
export const notifyRow = (count: number) => ({ label: '알림', value: `참석자에게 알림이 갑니다 · ${count}명`, ours: true });
export const DONE: Record<CalendarKind, string> = { calendar_add: '캘린더에 넣었어요', calendar_change: '일정을 바꿨어요', calendar_delete: '일정을 지웠어요' };
/** 앱이 쓰지 못한 까닭. 여기 있는 것은 다시 눌러도 같다. */
const WRITE_REFUSED: Record<string, string> = {
  changed: CHANGED_TEXT,
  expired: EXPIRED_TEXT,
  readonly: READONLY_TEXT,
  attendees: '참석자가 있는 일정은 캘린더 앱에서 바꿔 주세요',
};
const WRITE_DENIED_TEXT = '휴대폰의 캘린더 권한이 없어요. 설정에서 허용해 주세요.';
const DIRECT_TTL_MS = 60_000;

export interface Outcome {
  state: Extract<PendingActionState, 'done' | 'failed' | 'expired'>;
  text: string;
}

/** 캘린더를 켠 구글·Microsoft 연결. 먼저 연결한 것부터. `name` 은 카드에 보이는 말이고, 계정이 둘 이상이면 주소를 붙인다. */
export async function calendarConnections(deps: FeatureDeps, userId: string): Promise<Array<{ id: string; provider: ConnectProvider; email: string; name: string }>> {
  const rows = await deps.db
    .select({ id: connections.id, provider: connections.provider, email: connections.accountEmail })
    .from(connections)
    .where(and(eq(connections.userId, userId), inArray(connections.provider, [...OAUTH_PROVIDERS]), eq(connections.status, 'connected'), eq(connections.calendarOn, true)))
    .orderBy(connections.createdAt);
  return rows.map((r) => {
    const name = r.provider === 'microsoft' ? OUTLOOK_NAME : GOOGLE_NAME;
    return { ...r, name: rows.length > 1 ? `${name} · ${r.email}` : name };
  });
}

/** 일정을 넣을 연결. [said] 에 계정 주소나 서비스 이름이 있으면 그것, 아니면 먼저 연결한 것. */
export async function calendarConnection(deps: FeatureDeps, userId: string, said?: string): Promise<string | null> {
  const rows = await calendarConnections(deps, userId);
  const words = said?.toLowerCase() ?? '';
  const provider = /outlook|microsoft|아웃룩|마이크로소프트/.test(words) ? 'microsoft' : /google|구글/.test(words) ? 'google' : null;
  // 한 주소가 다른 주소의 끝에 들어 있을 수 있어 긴 것부터 본다.
  const named = rows.filter((r) => words.includes(r.email.toLowerCase())).sort((a, b) => b.email.length - a.email.length)[0];
  return (named ?? rows.find((r) => r.provider === provider) ?? rows[0])?.id ?? null;
}

export async function openWriter(deps: FeatureDeps, userId: string, connectionId: string, context: string) {
  const provider = await providerOf(deps, { userId, connectionId, context });
  const [url, writer] = provider === 'microsoft' ? [deps.connect.microsoft?.graphUrl, outlookCalendarWriter] : [deps.connect.google?.calendarUrl, googleCalendarWriter];
  if (!url) throw new ConnectionClosed('error');
  return writer(url, await openOAuth(deps, { userId, connectionId, context }));
}

/** 휴대폰에 쓰라고 시킨다. 답이 없으면 다시 누를 수 있고, 앱은 [actionId] 로 두 번 쓰지 않는다. */
export async function writePhone(
  deps: FeatureDeps,
  userId: string,
  action: Pick<typeof pendingActions.$inferSelect, 'id' | 'expiresAt'> & { kind: string },
  payload: CalendarAddPayload,
  target: PhoneTarget,
): Promise<Outcome> {
  const kind = action.kind as CalendarKind;
  const params: CalendarWriteParams = {
    actionId: action.id,
    op: kind === 'calendar_add' ? 'create' : kind === 'calendar_change' ? 'update' : 'delete',
    expiresAt: action.expiresAt!.toISOString(),
    timeZone: payload.timeZone,
    calendarId: target.calendarId,
    eventId: target.eventId,
    before: target.before,
    values: target.values,
    ...(target.scope ? { scope: target.scope } : {}),
  };
  const got = await requestDevice(deviceDeps(deps), { userId, deviceId: target.deviceId, kind: CALENDAR_WRITE, params: { ...params } });
  if (got.status === 'done') return { state: 'done', text: DONE[kind] };
  if (got.status === 'no_answer') return { state: 'failed', text: DEVICE_NO_ANSWER_TEXT };
  const reason = String(got.result.reason ?? '');
  const refused = WRITE_REFUSED[reason];
  if (refused) return { state: 'expired', text: refused };
  return { state: 'failed', text: reason === 'denied' ? WRITE_DENIED_TEXT : kind === 'calendar_add' ? FAILED_TEXT : '하지 못했어요' };
}

/** 이 차례의 가장 최근 사용자 말. 카드 없이 해도 되는지 여기에 비춰 본다. */
export interface LatestSaid {
  text: string;
  /** 받아쓰기로 옮긴 말이 들었다. */
  dictated: boolean;
  /** 이 차례에 메일·첨부·웹·다른 피클의 글을 읽었다. */
  read: boolean;
}

/** `quote` 가 가장 최근 말에 있고, 그 말을 근거로 삼아도 되는가. */
export function saidNow(latest: LatestSaid | undefined, input: unknown): string | null {
  const raw = (input as { quote?: unknown } | null)?.quote;
  const quote = typeof raw === 'string' ? raw.trim() : '';
  return latest && !latest.dictated && !latest.read && quote.length >= 2 && latest.text.includes(quote) ? quote : null;
}

export async function modesOfConnection(deps: FeatureDeps, connectionId: string): Promise<ActionModes> {
  const [row] = await deps.db.select({ actions: connections.actions }).from(connections).where(eq(connections.id, connectionId)).limit(1);
  return actionModes(row?.actions);
}

export async function modesOfPhone(deps: FeatureDeps, userId: string): Promise<ActionModes> {
  const [row] = await deps.db.select({ actions: users.phoneActions }).from(users).where(and(eq(users.id, userId))).limit(1);
  return actionModes(row?.actions);
}

export const modeOf = async (deps: FeatureDeps, userId: string, connectionId: string | undefined, key: ActionKey) =>
  (connectionId ? await modesOfConnection(deps, connectionId) : await modesOfPhone(deps, userId))[key];

/** 같은 말·같은 일을 다시 돌려도 한 번만 되게 하는 값. 구글의 이벤트 id 는 base32hex 라 16진수면 된다. */
export const seeded = (seed: string) => createHash('sha256').update(seed).digest('hex').slice(0, 32);

export interface Plan {
  kind: CalendarKind;
  payload: CalendarAddPayload;
  /** `ours` 는 서버가 지은 값이라 화면 언어로 옮긴다. */
  rows: Array<{ label: string; value: string; ours?: boolean }>;
  /** 카드의 물음과 단추. */
  title: string;
  approveLabel: string;
  /** 카드 없이 했을 때의 제목. */
  done: string;
  /** 카드로 올려야 하는 까닭. 없으면 바로 한다. */
  block: string | null;
  source?: string | null;
  quote?: string | null;
}

export type Settled = { ok: true; done: boolean; why?: string } | { ok: false; text: string; say: true };

const REVERSE: Record<CalendarKind, CalendarKind> = { calendar_add: 'calendar_delete', calendar_change: 'calendar_change', calendar_delete: 'calendar_add' };

/** 휴대폰에 쓴 일정은 id 를 돌려받지 못한다(옮기면 id 도 바뀐다). 쓴 값과 같은 것을 다시 찾는다. */
async function findWritten(deps: FeatureDeps, userId: string, target: PhoneTarget, timeZone: string): Promise<PhoneTarget | null> {
  const v = target.values!;
  const at = (s: string) => new Date(v.allDay ? `${s}T00:00:00Z` : s);
  const wanted = { id: '', title: v.title, start: at(v.start), end: at(v.end), allDay: v.allDay, place: v.location };
  const DAY = 24 * 60 * 60_000;
  try {
    const source = new DeviceCalendarSource(deps, userId);
    const found = (await source.list({ from: new Date(wanted.start.getTime() - DAY), to: new Date(wanted.end.getTime() + DAY), limit: 500, timeZone })).find(
      (ev) => ev.raw.calendarId === target.calendarId && (v.allDay ? ev.title === v.title && ev.raw.start === v.start : sameEvent(ev, wanted)),
    );
    if (!found) return null;
    const written: CalendarWriteValues = { title: found.title, start: found.raw.start, end: found.raw.end, allDay: found.allDay, location: found.place };
    return { deviceId: target.deviceId, calendarId: target.calendarId, eventId: found.id, before: written, values: null };
  } catch (e) {
    console.warn('[worker] 쓴 일정 찾기 실패', { error: (e as Error).name });
    return null;
  }
}

/** 카드를 올리거나, 막는 것이 없으면 바로 하고 「되돌리기」 카드를 남긴다. */
export async function settle(deps: FeatureDeps, o: { userId: string; taskId?: string }, plan: Plan): Promise<Settled> {
  const { payload } = plan;
  if (plan.block !== null) {
    await insertCalendarCard(deps, { userId: o.userId, taskId: o.taskId, kind: plan.kind, payload, title: plan.title, rows: plan.rows, approveLabel: plan.approveLabel, source: plan.source, quote: plan.quote });
    return { ok: true, done: false, why: plan.block };
  }
  const failed = (text: string): Settled => ({ ok: false, text, say: true });
  let back: Pick<CalendarAddPayload, 'google' | 'device'> | null = null;
  if (payload.device) {
    const target = payload.device;
    const got = await writePhone(deps, o.userId, { id: randomUUID(), kind: plan.kind, expiresAt: new Date(deps.now().getTime() + DIRECT_TTL_MS) }, payload, target);
    if (got.state !== 'done') return failed(got.text);
    const found = target.values ? await findWritten(deps, o.userId, target, payload.timeZone) : null;
    if (found) back = { device: plan.kind === 'calendar_add' ? found : { ...found, values: { ...target.before!, memo: null } } };
  } else {
    let reverse: GoogleChange | null;
    try {
      const writer = await openWriter(deps, o.userId, payload.connectionId!, '일정 바로 쓰기');
      reverse = await writer.apply(payload.google!);
    } catch (e) {
      console.warn('[worker] 일정 바로 쓰기 실패', { error: (e as Error).name });
      return failed(plan.kind === 'calendar_add' ? FAILED_TEXT : '하지 못했어요');
    }
    if (reverse) back = { google: reverse };
  }
  if (!back) {
    await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: `${plan.done}\n${plan.rows.map((r) => r.value).join('\n')}` }, clientId: `calendar-done:${randomUUID()}` });
    return { ok: true, done: true };
  }
  await insertCalendarCard(deps, {
    userId: o.userId,
    taskId: o.taskId,
    kind: REVERSE[plan.kind],
    payload: { ...(payload.connectionId ? { connectionId: payload.connectionId } : {}), ...back, event: payload.event, timeZone: payload.timeZone, sender: null, undo: true },
    title: plan.done,
    rows: plan.rows,
    approveLabel: UNDO_LABEL,
  });
  return { ok: true, done: true };
}
