// `scripts/staging` 의 대기 조건: 서버의 일은 말풍선·카드 뒤에도 이어진다. 가짜 사용자가 그 순서를 늦춰 놓는다.
import { afterEach, describe, it, vi } from 'vitest';
// @ts-expect-error 타입 없는 스크립트
import { night } from '../../../../scripts/staging/automations.mjs';
// @ts-expect-error 타입 없는 스크립트
import { briefingToday } from '../../../../scripts/staging/proactiveMail.mjs';

afterEach(() => vi.unstubAllGlobals());

type Frame = { type: string; payload: { state?: { rows?: Array<{ value: string }> } } };

/** 사건을 받는 가짜 사용자. `pick` 에 맞는 것이 1초 안에 오지 않으면 실패한다. */
function fakeClient(answer: (method: string, path: string, headers?: Record<string, string>) => unknown) {
  const frames: Frame[] = [];
  const waiters = new Set<() => void>();
  const emit = (type: string, payload: Frame['payload'] | object) => {
    frames.push({ type, payload });
    waiters.forEach((w) => w());
  };
  const next = (from: number, pick: (f: Frame) => unknown, what: string) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`시간 안에 오지 않았다: ${what}`)), 1000);
      const look = () => {
        const found = frames.slice(from).map(pick).find(Boolean);
        if (!found) return;
        clearTimeout(timer);
        waiters.delete(look);
        resolve(found);
      };
      waiters.add(look);
      look();
    });
  const call = async (method: string, path: string, _body?: unknown, headers?: Record<string, string>) => answer(method, path, headers);
  return { frames, emit, next, call, say: () => frames.length };
}

const bubble = (body: object) => ({ message: { role: 'pickle', body } });

describe('staging 확인의 대기 조건', () => {
  it('밤의 알림은 말풍선 뒤에 모인다: 모인 것을 본 뒤에 낮으로 옮긴다', async () => {
    let quiet = false;
    let held = 0;
    const c = fakeClient((method, path, headers) => {
      const zone = headers?.['x-time-zone'];
      if (zone) {
        const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
        quiet = hour < 8;
        if (!quiet && held > 0) c.emit('push', { data: { type: 'schedule', scheduleId: 'a', title: '밤사이 알려 드릴 일이 1건 있어요' } });
      }
      if (path === '/v1/automations') return { automations: [{ id: 'a', triggerType: 'cycle', state: 'on' }] };
      if (path === '/__dev/automations/a/due') {
        c.emit('message.created', bubble({ automationId: 'a' }));
        // 서버의 알림 관문: 말풍선을 낸 뒤 그때의 시간대로 가른다.
        setTimeout(() => {
          if (quiet) held += 1;
          else c.emit('push', { data: { type: 'schedule', scheduleId: 'a', title: '자동화 알림이 있어요' } });
        }, 20);
      }
      return { held, ready: true };
    });
    c.say = () => {
      const from = c.frames.length;
      c.emit('message.created', bubble({ automationId: 'a', automationCard: 'made' }));
      return from;
    };
    await night(c, 'r', AbortSignal.timeout(2000));
  });

  it('산책 일정 카드를 기다린다: 앞서 연결에서 온 다른 일정 카드로 넘어가지 않는다', async () => {
    const calendarCard = (title: string) => c.emit('card.created', { bundleRef: 'calendar-add-card@3', state: { rows: [{ label: '제목', value: title }] } });
    const c = fakeClient((_method, path) => {
      if (path === '/v1/schedules') return { schedules: [{ id: 'b', kind: 'briefing', rule: { time: '07:30' } }] };
      if (path === '/v1/phone-data') return { deviceId: 'd' };
      if (path === '/__dev/schedules/b/due') {
        const walked = c.frames.some((f) => f.payload.state?.rows?.[0]?.value === '산책 약속');
        const sections = [{ title: '날씨', lines: ['맑음 · 최저 1°C 최고 9°C'] }, ...(walked ? [{ title: '제안', lines: ['일정 제안: 산책 약속'] }] : [])];
        c.emit('card.created', { bundleRef: 'briefing-card@2', state: { sections } });
      }
      return { ready: true };
    });
    vi.stubGlobal('fetch', async () => {
      calendarCard('다음 주 회의 시간');
      setTimeout(() => calendarCard('산책 약속'), 20);
      return { ok: true };
    });
    await briefingToday(c, { origin: 'http://google.test', signal: AbortSignal.timeout(2000), account: 'a@example.com' });
  });
});
