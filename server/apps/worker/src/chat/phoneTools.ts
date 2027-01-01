// 휴대폰의 알람·타이머와 사진 가져오기(명세 21 §16.31). 켠 휴대폰이 있을 때만 도구를 준다.
import { and, eq, isNotNull, isNull, like } from 'drizzle-orm';
import { PHONE_CLOCK_TOOL, PHONE_PHOTOS_TOOL, phoneAccessToolSet, phoneToolSet, REQUEST_PHONE_ACCESS, type AgentCall } from '@pickle/agent';
import { artifacts, devices, sessions, users } from '@pickle/db';
import { askPhoneDevices, phoneKinds, postMessage } from '@pickle/events';
import { DEFAULT_TIME_ZONE, parseClockAsk, parseUploaded, PHONE_CLOCK, PHONE_PHOTO_LIMIT, PHONE_PHOTOS, type ClockAsk, type PhoneAccessKind } from '@pickle/protocol';
import type { ChatToolResult, FeatureDeps, WorkerFeature } from '@pickle/core/base/feature.js';
import { saidWithAttachments } from '@pickle/core/chat/attachments.js';
import { deviceDeps } from '@pickle/core/base/device.js';
import { offerConnectCard, RESUME_MS } from '@pickle/core/connect/reconnect.js';
import { phoneLines, readPhone } from '@pickle/core/connect/phoneData.js';
import { DEVICE_NO_ANSWER_TEXT } from '../connect/deviceCalendar.js';

/** 앱이 사진을 줄여 올리는 시간까지 기다린다. */
const PHOTO_WAIT_MS = 60_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const photoLimit = (env: NodeJS.ProcessEnv): number => {
  const n = Number(env.PHONE_PHOTO_LIMIT);
  return Number.isSafeInteger(n) && n > 0 ? n : PHONE_PHOTO_LIMIT;
};

type Outcome = Pick<ChatToolResult, 'ok' | 'text' | 'opens'>;

const zoneOfUser = async (deps: FeatureDeps, userId: string): Promise<string> => (await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1))[0]?.timezone ?? DEFAULT_TIME_ZONE;

const unread = (status: 'no_device' | 'no_answer' | 'failed'): Outcome => ({
  ok: false,
  text: status === 'failed' ? '휴대폰이 하지 못했다. 휴대폰의 권한을 확인해 달라고 말한다.' : `휴대폰이 답하지 않았다. 「${DEVICE_NO_ANSWER_TEXT}」라고 말한다.`,
});

const DONE: Record<ClockAsk['action'], string> = { set_alarm: '알람을 맞췄다.', cancel_alarm: '알람 끄기를 휴대폰에 넘겼다.', start_timer: '타이머를 시작했다.' };

export async function runClock(deps: FeatureDeps, userId: string, input: unknown): Promise<Outcome> {
  const ask = parseClockAsk(input);
  if (!ask) return { ok: false, text: '알람은 time(HH:MM), 타이머는 minutes 나 seconds 가 있어야 한다.' };
  const got = await askPhoneDevices(deviceDeps(deps), { userId, phoneKind: 'alarm', kind: PHONE_CLOCK, params: { ...ask } });
  if (got.status === 'done') return { ok: true, text: DONE[ask.action] };
  if (got.status === 'failed' && got.result.reason === 'not_found') return { ok: false, text: '끌 알람을 찾지 못했다.' };
  return unread(got.status);
}

export async function runPhotos(deps: FeatureDeps, userId: string, messageId: string, input: unknown, env: NodeJS.ProcessEnv = process.env): Promise<Outcome> {
  const i = (input ?? {}) as { action?: unknown; from?: unknown; to?: unknown; ids?: unknown };
  const limit = photoLimit(env);
  if (i.action !== 'bring') {
    const date = (v: unknown) => (typeof v === 'string' && DATE.test(v) ? v : undefined);
    const got = await readPhone(deps, userId, 'photos', { from: date(i.from), to: date(i.to) });
    if (got.status !== 'done') return unread(got.status);
    if (!got.items.length) return { ok: true, text: '그 기간의 사진이 없다.' };
    const lines = phoneLines('photos', got.items, await zoneOfUser(deps, userId)).map((line, n) => `${line} (id: ${got.items[n]!.id ?? ''})`);
    return { ok: true, text: `${lines.join('\n')}${got.truncated ? '\n더 있다. 기간을 좁힌다.' : ''}\n필요한 것만 골라 bring 으로 가져온다. 한 번에 ${limit}장까지다.` };
  }
  const ids = Array.isArray(i.ids) ? [...new Set(i.ids.filter((v): v is string => typeof v === 'string' && v.length > 0))].slice(0, limit) : [];
  if (!ids.length) return { ok: false, text: 'ids 에 list 에서 본 id 를 넣는다.' };
  // 목록을 읽은 그 기기에 시켜야 하므로 가장 최근에 쓴 기기 하나에만 묻는다.
  const got = await askPhoneDevices({ ...deviceDeps(deps), waitMs: Math.max(deps.connect.deviceWaitMs ?? 0, PHOTO_WAIT_MS) }, { userId, phoneKind: 'photos', kind: PHONE_PHOTOS, params: { ids } });
  if (got.status !== 'done') return unread(got.status);
  const brought: string[] = [];
  const opens: string[] = [];
  for (const artifactId of parseUploaded(got.result).slice(0, limit)) {
    // 방금 올렸고 아직 어느 말에도 붙지 않은 내 사진만 받는다.
    const [file] = await deps.db
      .select()
      .from(artifacts)
      .where(and(eq(artifacts.id, artifactId), eq(artifacts.userId, userId), isNotNull(artifacts.clientId), isNull(artifacts.messageId), isNull(artifacts.deletedAt), like(artifacts.mime, 'image/%')));
    if (!file) continue;
    const body = { artifactId: file.id, name: file.name, mime: file.mime, size: file.size };
    const { message } = await postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'file', body, clientId: `photo:${messageId}:${file.id}`, tainted: true });
    await deps.db.update(artifacts).set({ messageId: message.id, tainted: true }).where(eq(artifacts.id, file.id));
    brought.push(saidWithAttachments({ attachments: [{ artifactId: file.id, name: file.name }] }));
    opens.push(file.id);
  }
  return brought.length ? { ok: true, text: `채팅에 가져왔다. 아래 내용을 보고 답한다.\n${brought.join('\n')}`, opens } : { ok: false, text: '사진을 가져오지 못했다.' };
}

const ACCESS_NAMES: Record<PhoneAccessKind, string> = { alarm: '알람·타이머', photos: '사진', steps: '걸음 수', reminders: '미리 알림', music: '음악', screen_time: '스크린 타임', location: '위치' };
export const ACCESS_TITLES: Record<PhoneAccessKind, string> = {
  alarm: '휴대폰의 알람·타이머 접근을 허용해 주세요',
  photos: '휴대폰의 사진 접근을 허용해 주세요',
  steps: '휴대폰의 걸음 수 접근을 허용해 주세요',
  reminders: '휴대폰의 미리 알림 접근을 허용해 주세요',
  music: '휴대폰의 음악 접근을 허용해 주세요',
  screen_time: '휴대폰의 스크린 타임 접근을 허용해 주세요',
  location: '휴대폰의 위치 접근을 허용해 주세요',
};

/** 로그인한 휴대폰에 있는데 아직 켜지 않은 것. 미리 알림은 아이폰에만 있다. */
async function offKinds(deps: FeatureDeps, userId: string, on: Set<string>): Promise<PhoneAccessKind[]> {
  const phones = await deps.db
    .select({ platform: devices.platform })
    .from(devices)
    .innerJoin(sessions, and(eq(sessions.deviceId, devices.id), eq(sessions.userId, devices.userId)))
    .where(and(eq(devices.userId, userId), isNull(sessions.revokedAt)));
  if (!phones.length) return [];
  const iphone = phones.some((p) => p.platform === 'ios');
  return (Object.keys(ACCESS_NAMES) as PhoneAccessKind[]).filter((k) => !on.has(k) && (k !== 'reminders' || iphone));
}

async function askAccess(deps: FeatureDeps, ctx: { userId: string; messageId: string }, off: PhoneAccessKind[], input: unknown): Promise<Outcome & Pick<ChatToolResult, 'noticed' | 'endsTurn'>> {
  const kind = off.find((k) => k === (input as { kind?: unknown } | null)?.kind);
  if (!kind) return { ok: false, text: 'kind 는 도구에 적힌 것 가운데 하나다.' };
  await offerConnectCard(deps, {
    userId: ctx.userId,
    messageId: ctx.messageId,
    provider: `phone:${kind}`,
    resumeUntil: new Date(deps.now().getTime() + RESUME_MS).toISOString(),
    card: { title: ACCESS_TITLES[kind], body: '허용하면 하던 부탁을 이어서 할게요.', buttonLabel: '접근 허용' },
  });
  return { ok: true, noticed: true, endsTurn: true, text: `휴대폰의 ${ACCESS_NAMES[kind]} 허용 카드를 띄웠다.` };
}

export const phoneToolsFeature: WorkerFeature = {
  name: 'phone-tools',
  async chatTools(deps, ctx) {
    const on = await phoneKinds(deps.db, ctx.userId);
    const have = { clock: on.has('alarm'), photos: on.has('photos') };
    const off = await offKinds(deps, ctx.userId, on);
    if (!have.clock && !have.photos && !off.length) return null;
    return {
      tools: { ...phoneToolSet(have), ...(off.length ? phoneAccessToolSet(off) : {}) },
      ownsTime: [PHONE_PHOTOS_TOOL],
      run: async (calls: AgentCall[]) => {
        const results: ChatToolResult[] = [];
        for (const call of calls) {
          if (call.name === REQUEST_PHONE_ACCESS) {
            results.push({ call, ...(await askAccess(deps, ctx, off, call.input)) });
            continue;
          }
          const got = call.name === PHONE_CLOCK_TOOL ? await runClock(deps, ctx.userId, call.input) : await runPhotos(deps, ctx.userId, ctx.messageId, call.input);
          results.push({ call, ...got });
        }
        return results;
      },
    };
  },
};
