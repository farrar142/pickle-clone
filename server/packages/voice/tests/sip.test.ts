import { SipCallError } from 'livekit-server-sdk';
import { describe, expect, it } from 'vitest';
import { createCarrier, ensureInbound, SipLine, type DialRequest } from '../src/index.js';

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
    [486, { kind: 'declined' }],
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

describe('ensureInbound', () => {
  const sip = { number: '07000000000', allowedAddresses: ['192.0.2.0/24'], inboundTls: { cert: 'c', key: 'k' } };
  function server() {
    const trunks: Array<Record<string, unknown>> = [];
    const rules: Array<Record<string, unknown>> = [];
    const client = {
      listSipInboundTrunk: async () => trunks,
      createSipInboundTrunk: async (name: string, numbers: string[], options: object) => (trunks.push({ sipTrunkId: 't1', name, numbers, ...options }), trunks[0]),
      updateSipInboundTrunk: async () => undefined,
      deleteSipTrunk: async () => void trunks.pop(),
      listSipDispatchRule: async () => rules,
      createSipDispatchRule: async (rule: object, options: object) => void rules.push({ sipDispatchRuleId: 'r1', rule, ...options }),
      deleteSipDispatchRule: async () => void rules.pop(),
    };
    return { client: client as never, trunks, rules };
  }

  it('이미 있는 트렁크의 numbers 도 비운다', async () => {
    const { client, trunks } = server();
    trunks.push({ sipTrunkId: 't1', name: 'pickle-inbound', numbers: [sip.number] });
    const updated: Array<{ numbers: string[] }> = [];
    Object.assign(client, { updateSipInboundTrunk: async (_: string, trunk: { numbers: string[] }) => void updated.push(trunk) });
    await ensureInbound(client, carrier, sip);
    expect(updated.map((t) => t.numbers)).toEqual([[]]);
  });

  it('여러 번 해도 트렁크와 rule 은 하나이고, 인증서가 없으면 지운다', async () => {
    const { client, trunks, rules } = server();
    await ensureInbound(client, carrier, sip);
    await ensureInbound(client, carrier, sip);
    // To 가 번호와 글자까지 같지 않아도 받도록 numbers 는 비우고 주소로만 막는다.
    expect(trunks).toMatchObject([{ numbers: [], allowedAddresses: sip.allowedAddresses, headersToAttributes: { 'X-KAT-CallId': 'phone.callId' } }]);
    expect(rules).toMatchObject([{ rule: { type: 'callee', roomPrefix: 'phone-in', randomize: true }, hidePhoneNumber: false, trunkIds: ['t1'] }]);
    await ensureInbound(client, carrier, { ...sip, inboundTls: null });
    expect([trunks, rules]).toEqual([[], []]);
  });
});
