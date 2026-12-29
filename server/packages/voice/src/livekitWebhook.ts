// LiveKit 이 api 에 보내는 webhook 가운데 걸어 온 전화만 읽는다(명세 14 §9).
import { ParticipantInfo_Kind } from '@livekit/protocol';
import { WebhookReceiver } from 'livekit-server-sdk';
import { INBOUND_ATTRIBUTES, INBOUND_ROOM_PREFIX } from './sip.js';

export interface InboundJoin {
  room: string;
  /** 업체의 통화 id. 헤더가 없으면 livekit-sip 의 id. */
  sipCallId: string;
  /** 상대 번호. 숨겼으면 업체가 주는 글(`anonymous`) 그대로거나 빈 값. */
  caller: string;
  /** 걸려 온 번호(업체의 `X-KAT-To`). 헤더가 없으면 빈 값. */
  called: string;
}

/** 서명이 틀리면 던진다. 걸어 온 전화의 SIP 참가자가 들어온 것이 아니면 null. */
export function createInboundReader(livekit: { apiKey: string; apiSecret: string }): (body: string, authorization: string | undefined) => Promise<InboundJoin | null> {
  const receiver = new WebhookReceiver(livekit.apiKey, livekit.apiSecret);
  return async (body, authorization) => {
    const event = await receiver.receive(body, authorization);
    const { participant, room } = event;
    if (event.event !== 'participant_joined' || !room || participant?.kind !== ParticipantInfo_Kind.SIP || !room.name.startsWith(INBOUND_ROOM_PREFIX)) return null;
    const attributes = participant.attributes;
    const sipCallId = attributes[INBOUND_ATTRIBUTES.providerCallId] || attributes['sip.callID'];
    return sipCallId ? { room: room.name, sipCallId, caller: attributes['sip.phoneNumber'] ?? '', called: attributes[INBOUND_ATTRIBUTES.calledNumber] ?? '' } : null;
  };
}
