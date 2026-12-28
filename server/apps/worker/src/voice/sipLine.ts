// 실제 전화의 회선 조립(명세 14 §13). `PHONE_LINE=sip` 인 voice 만 쓴다.
import { RoomServiceClient, SipClient } from 'livekit-server-sdk';
import type { LiveKitSettings, PhoneSipSettings } from '@pickle/protocol';
import { createCarrier, ensureInbound, ensureOutboundTrunk, SipLine, type RoomSession } from '@pickle/voice';

/** 참가자를 지우는 것은 끊기라 오래 기다리지 않는다. */
const REQUEST_TIMEOUT_SECONDS = 5;

export interface SipLines {
  line(room: RoomSession): SipLine;
  /** 발신 트렁크를 지금 값으로 맞춘다. 실패하면 다음에 다시 한다. */
  trunk(): Promise<string>;
  /** 수신 트렁크와 dispatch rule 을 맞춘다. 수신 설정이 없으면 지운다. */
  inbound(): Promise<void>;
}

export function createSipLines(livekit: LiveKitSettings, sip: PhoneSipSettings): SipLines {
  const carrier = createCarrier(sip.carrier);
  const client = new SipClient(livekit.url, livekit.apiKey, livekit.apiSecret);
  const rooms = new RoomServiceClient(livekit.url, livekit.apiKey, livekit.apiSecret, { requestTimeout: REQUEST_TIMEOUT_SECONDS });
  let ready: Promise<string> | null = null;
  const trunk = () =>
    (ready ??= ensureOutboundTrunk(client, carrier, sip).catch((e: unknown) => {
      ready = null;
      throw e;
    }));
  return { trunk, inbound: () => ensureInbound(client, carrier, sip), line: (room) => new SipLine({ sip: client, rooms, trunkId: trunk, carrier, room }) };
}
