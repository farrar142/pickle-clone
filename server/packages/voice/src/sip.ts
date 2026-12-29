// 실제 전화의 발신(명세 14 §13). LiveKit SIP 참가자를 `PhoneLine` 뒤에 두고, 업체마다 다른 것은 `Carrier` 에만 둔다.
import { SIPInboundTrunkInfo, SIPMediaConfig, SIPMediaEncryption, SIPOutboundTrunkInfo, SIPTransport } from '@livekit/protocol';
import { SipCallError, TwirpError, type SipClient } from 'livekit-server-sdk';
import type { Carrier, DialRequest, DialResult, PhoneLine, RoomSession } from './index.js';

type Failed = Exclude<DialResult, { kind: 'answered' }>;

const NETWORK: Failed = { kind: 'failed', reason: 'network' };

function outcome(sipStatus: number): Failed {
  if (sipStatus === 486 || sipStatus === 600 || sipStatus === 603) return { kind: 'declined' };
  if (sipStatus === 408 || sipStatus === 480 || sipStatus === 487) return { kind: 'no_answer' };
  if (sipStatus === 404 || sipStatus === 410 || sipStatus === 484 || sipStatus === 604) return { kind: 'failed', reason: 'unknown_number' };
  if (sipStatus === 401 || sipStatus === 403 || sipStatus === 407) return { kind: 'failed', reason: 'auth' };
  if (sipStatus === 402 || sipStatus === 500 || sipStatus === 503) return { kind: 'failed', reason: 'capacity' };
  return NETWORK;
}

/** 걸어 온 전화의 참가자 속성 가운데 업체 헤더에서 옮기는 것. */
export const INBOUND_ATTRIBUTES = { calledNumber: 'phone.to', providerCallId: 'phone.callId' } as const;

/** `fake` 는 업체와 같은 규칙을 따르는 시험용 상대다. */
export function createCarrier(name: Carrier['name']): Carrier {
  return {
    name,
    outboundTrunk: ({ host, port, username, password, number }) => ({ address: `${host}:${port}`, username, password, number }),
    callerId: (number) => number,
    outcome,
    billingUnitSeconds: 60,
    inboundHeaders: { 'X-KAT-To': INBOUND_ATTRIBUTES.calledNumber, 'X-KAT-CallId': INBOUND_ATTRIBUTES.providerCallId },
  };
}

export const TRUNK_NAME = 'pickle-outbound';

/** 발신 트렁크를 만들거나 지금 값으로 맞춘다. 여러 번 해도 같다. */
export async function ensureOutboundTrunk(
  client: Pick<SipClient, 'listSipOutboundTrunk' | 'createSipOutboundTrunk' | 'updateSipOutboundTrunk'>,
  carrier: Carrier,
  sip: Parameters<Carrier['outboundTrunk']>[0],
): Promise<string> {
  const trunk = carrier.outboundTrunk(sip);
  const options = {
    transport: SIPTransport.SIP_TRANSPORT_TLS,
    authUsername: trunk.username,
    authPassword: trunk.password,
    media: new SIPMediaConfig({ encryption: SIPMediaEncryption.SIP_MEDIA_ENCRYPT_REQUIRE }),
  };
  const numbers = [carrier.callerId(trunk.number)];
  const found = (await client.listSipOutboundTrunk()).find((t) => t.name === TRUNK_NAME);
  if (!found) return (await client.createSipOutboundTrunk(TRUNK_NAME, trunk.address, numbers, options)).sipTrunkId;
  await client.updateSipOutboundTrunk(found.sipTrunkId, new SIPOutboundTrunkInfo({ name: TRUNK_NAME, address: trunk.address, numbers, ...options }));
  return found.sipTrunkId;
}

export const INBOUND_NAME = 'pickle-inbound';
/** dispatch rule 이 만드는 방 이름의 앞. api 는 이 방의 SIP 참가자만 걸어 온 전화로 본다. */
export const INBOUND_ROOM_PREFIX = 'phone-in';
/** 업체가 울리는 30초보다 짧게 둔다. */
const INBOUND_RINGING_SECONDS = 25;

type InboundClient = Pick<
  SipClient,
  'listSipInboundTrunk' | 'createSipInboundTrunk' | 'updateSipInboundTrunk' | 'deleteSipTrunk' | 'listSipDispatchRule' | 'createSipDispatchRule' | 'deleteSipDispatchRule'
>;

/**
 * 수신 트렁크와 dispatch rule 을 지금 값으로 맞춘다. 수신 인증서가 없는 서버에서는 지운다. 여러 번 해도 같다.
 */
export async function ensureInbound(
  client: InboundClient,
  carrier: Carrier,
  sip: { allowedAddresses: string[]; inboundTls: object | null },
): Promise<void> {
  const trunk = (await client.listSipInboundTrunk()).find((t) => t.name === INBOUND_NAME);
  const rules = (await client.listSipDispatchRule()).filter((r) => r.name === INBOUND_NAME);
  if (!sip.inboundTls) {
    for (const rule of rules) await client.deleteSipDispatchRule(rule.sipDispatchRuleId);
    if (trunk) await client.deleteSipTrunk(trunk.sipTrunkId);
    return;
  }
  const options = {
    allowedAddresses: sip.allowedAddresses,
    headersToAttributes: carrier.inboundHeaders,
    media: new SIPMediaConfig({ encryption: SIPMediaEncryption.SIP_MEDIA_ENCRYPT_REQUIRE }),
    ringingTimeout: INBOUND_RINGING_SECONDS,
  };
  // numbers 는 INVITE 의 To 와 글자째 견준다. +82 꼴이나 업체에 적은 URI 의 사용자 이름이 오면 404 라서 비우고,
  // 보낸 곳은 allowedAddresses 로, 걸려 온 번호는 api 가 헤더로 확인한다.
  const numbers: string[] = [];
  let trunkId = trunk?.sipTrunkId;
  if (trunkId) {
    const { ringingTimeout, ...rest } = options;
    await client.updateSipInboundTrunk(trunkId, new SIPInboundTrunkInfo({ name: INBOUND_NAME, numbers, ...rest, ringingTimeout: { seconds: BigInt(ringingTimeout) } }));
  } else trunkId = (await client.createSipInboundTrunk(INBOUND_NAME, numbers, options)).sipTrunkId;
  if (rules.some((r) => r.trunkIds.includes(trunkId))) return;
  for (const rule of rules) await client.deleteSipDispatchRule(rule.sipDispatchRuleId);
  // 방 이름에 상대 번호가 들지 않게 INVITE 의 To 로 만들고 뒤에 임의 글자를 붙인다. 상대 번호는 참가자 속성으로만 온다.
  await client.createSipDispatchRule({ type: 'callee', roomPrefix: INBOUND_ROOM_PREFIX, randomize: true }, { name: INBOUND_NAME, trunkIds: [trunkId], hidePhoneNumber: false });
}

export interface SipLineDeps {
  sip: Pick<SipClient, 'createSipParticipant'>;
  rooms: { removeParticipant(room: string, identity: string): Promise<unknown> };
  /** 발신 트렁크 id. 아직 없으면 만든다. */
  trunkId(): Promise<string>;
  carrier: Carrier;
  /** 피클이 들어가 있는 방. */
  room: Pick<RoomSession, 'onParticipant'> & { sendDtmf?(digit: string): Promise<void> };
}

/** 통화 하나에 하나. */
export class SipLine implements PhoneLine {
  private peer: { room: string; identity: string } | null = null;

  constructor(private readonly deps: SipLineDeps) {}

  static identity(phoneCallId: string): string {
    return `sip-${phoneCallId}`;
  }

  async dial(call: DialRequest, signal: AbortSignal): Promise<DialResult> {
    if (signal.aborted || !call.number) return NETWORK;
    const identity = SipLine.identity(call.phoneCallId);
    this.peer = { room: call.room, identity };
    const stop = () => void this.hangup();
    // 참가자가 생기기 전에 끊으면 지울 것이 없다. 들어오는 때에 다시 지운다.
    this.deps.room.onParticipant((who, here) => {
      if (who === identity && here && signal.aborted) stop();
    });
    signal.addEventListener('abort', stop, { once: true });
    try {
      const trunkId = await this.deps.trunkId();
      if (signal.aborted) return NETWORK;
      await this.deps.sip.createSipParticipant(trunkId, call.number, call.room, {
        participantIdentity: identity,
        // 참가자 속성에서 번호를 뺀다. 상대에게 보이는 발신번호는 그대로다.
        hidePhoneNumber: true,
        waitUntilAnswered: true,
        ringingTimeout: call.ringSeconds,
        maxCallDuration: call.maxSeconds,
      });
      if (!signal.aborted) return { kind: 'answered', participantIdentity: identity };
      await this.hangup();
      return NETWORK;
    } catch (e) {
      return this.failure(e);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  private failure(e: unknown): Failed {
    if (e instanceof SipCallError && e.sipStatusCode) return this.deps.carrier.outcome(e.sipStatusCode);
    if (!(e instanceof TwirpError)) return NETWORK;
    // 울림 시한은 SIP 응답 없이 온다.
    if (e.status === 408) return { kind: 'no_answer' };
    // 인증을 거듭 거절당하면 SIP 상태 없이 글로만 온다.
    if (/last response 40[137]\b/.test(e.message)) return this.deps.carrier.outcome(407);
    return NETWORK;
  }

  async hangup(): Promise<void> {
    if (!this.peer) return;
    // 이미 없으면 된 것이다. 번호가 섞일 수 있어 오류 글은 남기지 않는다.
    await this.deps.rooms.removeParticipant(this.peer.room, this.peer.identity).catch(() => {});
  }

  async sendDtmf(digit: string): Promise<void> {
    if (!/^[0-9*#]$/.test(digit)) throw new Error('invalid_dtmf');
    await this.deps.room.sendDtmf?.(digit);
  }
}
