import { SipCallError, TwirpError } from 'livekit-server-sdk';
import { describe, expect, it } from 'vitest';
import { createCarrier, removeInbound, SipLine, type DialRequest } from '../src/index.js';

const carrier = createCarrier('fake');
const request: DialRequest = { phoneCallId: 'p', userId: 'u', callId: 'c', room: 'c', number: '0200000001', ringSeconds: 60, maxSeconds: 300 };

function line(create: () => Promise<unknown>) {
  const removed: string[] = [];
  const listeners: Array<(identity: string, joined: boolean) => void> = [];
  const sip = new SipLine({
    sip: { createSipParticipant: create as never },
    rooms: { removeParticipant: async (_room, identity) => void removed.push(identity) },
    trunkId: async () => 'trunk',
    carrier,
    room: { onParticipant: (l) => void listeners.push(l) },
  });
  return { sip, removed, join: (identity: string) => listeners.forEach((l) => l(identity, true)) };
}

describe('SipLine', () => {
  it.each([
    [486, { kind: 'declined', busy: true }],
    [603, { kind: 'declined' }],
    [408, { kind: 'no_answer' }],
    [480, { kind: 'no_answer' }],
    [404, { kind: 'failed', reason: 'unknown_number' }],
    [403, { kind: 'failed', reason: 'auth' }],
    [503, { kind: 'failed', reason: 'capacity' }],
    [488, { kind: 'failed', reason: 'network' }],
  ])('SIP %i', async (status, result) => {
    const error = new SipCallError('TwirpError', 'x', 500, 'unknown', { sip_status_code: String(status) });
    const { sip } = line(async () => Promise.reject(error));
    expect(await sip.dial(request, new AbortController().signal)).toEqual(result);
  });

  // SIP 상태 없이 온 408 의 글. 뒤의 것은 livekit-sip v1.30.0 이 거절 응답(407 등)을 받고도 트랜잭션 끝을 먼저 읽을 때다(livekit/sip#950).
  it.each([
    ['sip request timed out', { kind: 'no_answer' }],
    ['transaction failed to complete (0 intermediate responses)', { kind: 'failed', reason: 'network' }],
  ])('SIP 상태 없는 408: %s', async (message, result) => {
    const error = new TwirpError('TwirpError', message, 408, 'canceled');
    const { sip } = line(async () => Promise.reject(error));
    expect(await sip.dial(request, new AbortController().signal)).toEqual(result);
  });

  it('참가자가 생기기 전에 끊으면 들어오는 때에 지운다', async () => {
    const stop = new AbortController();
    let settle!: () => void;
    let called!: () => void;
    const invited = new Promise<void>((resolve) => (called = resolve));
    const { sip, removed, join } = line(() => {
      called();
      return new Promise<void>((resolve) => (settle = resolve));
    });
    const dialing = sip.dial(request, stop.signal);
    await invited;
    stop.abort();
    removed.length = 0;
    join('sip-p');
    expect(removed).toEqual(['sip-p']);
    settle();
    expect(await dialing).toEqual({ kind: 'failed', reason: 'network' });
  });

  it('숫자가 아닌 것은 누르지 않는다', async () => {
    await expect(line(async () => {}).sip.sendDtmf('a')).rejects.toThrow('invalid_dtmf');
  });
});

describe('removeInbound', () => {
  it('전에 만든 수신 트렁크와 rule 만 지우고, 여러 번 해도 된다', async () => {
    const trunks = [{ sipTrunkId: 't1', name: 'pickle-inbound' }, { sipTrunkId: 't2', name: 'other' }];
    const rules = [{ sipDispatchRuleId: 'r1', name: 'pickle-inbound' }, { sipDispatchRuleId: 'r2', name: 'other' }];
    const drop = <T>(list: T[], match: (v: T) => boolean) => void list.splice(list.findIndex(match), 1);
    const client = {
      listSipInboundTrunk: async () => [...trunks],
      deleteSipTrunk: async (id: string) => drop(trunks, (t) => t.sipTrunkId === id),
      listSipDispatchRule: async () => [...rules],
      deleteSipDispatchRule: async (id: string) => drop(rules, (r) => r.sipDispatchRuleId === id),
    } as never;
    await removeInbound(client);
    await removeInbound(client);
    expect(trunks.map((t) => t.name)).toEqual(['other']);
    expect(rules.map((r) => r.name)).toEqual(['other']);
  });
});
