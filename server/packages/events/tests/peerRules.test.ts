import { describe, expect, it } from 'vitest';
import { allowedActions, closeAfterReply, kstDayStart, openRefusal } from '../src/peer/rules.js';

const DAY = 24 * 60 * 60 * 1000;

describe('용건 규칙', () => {
  it('차례마다 쓸 수 있는 것', () => {
    expect(allowedActions({ side: 'requester', n: 0, asks: 0, proposals: 0 })).toEqual(['reply', 'ask_owner']);
    expect(allowedActions({ side: 'requester', n: 2, asks: 0, proposals: 0 })).toEqual(['reply', 'ask_owner', 'propose']);
    expect(allowedActions({ side: 'responder', n: 1, asks: 0, proposals: 0 })).toEqual(['reply', 'ask_owner', 'propose', 'request_owner_action']);
    expect(allowedActions({ side: 'responder', n: 5, asks: 2, proposals: 3 })).toEqual(['reply']);
  });

  it('말을 보낸 뒤 닫는 까닭', () => {
    expect(closeAfterReply({ first: true, close: true, modelMessages: 1 })).toBeNull();
    expect(closeAfterReply({ first: false, close: true, modelMessages: 2 })).toBe('done');
    expect(closeAfterReply({ first: false, close: false, modelMessages: 7 })).toBeNull();
    expect(closeAfterReply({ first: false, close: false, modelMessages: 8 })).toBe('limit');
  });

  it('새 용건의 한도', () => {
    const o = { openWithPeer: 0, todayWithPeer: 0, todayTotal: 0, accountAgeMs: 30 * DAY };
    expect(openRefusal(o)).toBeNull();
    expect(openRefusal({ ...o, openWithPeer: 3 })).toBe('concurrent');
    expect(openRefusal({ ...o, todayWithPeer: 10 })).toBe('daily');
    expect(openRefusal({ ...o, todayTotal: 29 })).toBeNull();
    expect(openRefusal({ ...o, todayTotal: 30 })).toBe('daily_total');
    expect(openRefusal({ ...o, todayTotal: 3, accountAgeMs: DAY })).toBe('daily_total');
  });

  it('하루는 한국 시간으로 센다', () => {
    expect(kstDayStart(new Date('2026-12-23T16:00:00Z')).toISOString()).toBe('2026-12-23T15:00:00.000Z');
    expect(kstDayStart(new Date('2026-12-23T14:59:00Z')).toISOString()).toBe('2026-12-22T15:00:00.000Z');
  });
});
