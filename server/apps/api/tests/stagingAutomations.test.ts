// `scripts/staging/automations.mjs` 는 밤에 돌려도 모든 갈래의 계정을 낮으로 옮기고 시작한다(밤에는 폰 알림을 모은다).
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error 타입 없는 스크립트
import { automations } from '../../../../scripts/staging/automations.mjs';

afterEach(() => vi.useRealTimers());

const hourIn = (timeZone: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

describe('automations.mjs', () => {
  it('새벽에 돌려도 갈래마다 계정의 시간대를 낮으로 옮기고 시작한다', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-01T03:00:00+09:00') });
    const first = new Map<string, string | undefined>();
    const halt = () => {
      throw new Error('여기까지');
    };
    const client = async (name: string) => ({
      call: async (_method: string, _path: string, _body?: unknown, headers?: Record<string, string>) => {
        if (!first.has(name)) first.set(name, headers?.['x-time-zone']);
        return { automations: [] };
      },
      say: halt,
      vault: { open: halt },
      frames: [],
    });
    await expect(automations({ client, shop: 'http://shop.test', run: 'r', prefix: 'p' })).rejects.toThrow('여기까지');
    expect([...first.keys()].sort()).toEqual(['auto', 'auto-computer', 'auto-mail', 'auto-web']);
    for (const zone of first.values()) expect(hourIn(zone!)).toBe(13);
  });
});
