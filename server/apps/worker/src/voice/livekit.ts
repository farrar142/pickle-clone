// LiveKit 방에 에이전트로 들어간다(명세 07 §4·§14). 네이티브 모듈(`@livekit/rtc-node`)은 glibc 이미지에서만 돈다.
import { errorKind } from '@pickle/agent';
import {
  AudioFrame,
  AudioSource,
  AudioStream,
  LocalAudioTrack,
  Room,
  RoomEvent,
  TrackKind,
  TrackPublishOptions,
  TrackSource,
  type RemoteTrack,
} from '@livekit/rtc-node';
import { AccessToken } from 'livekit-server-sdk';
import type { LiveKitSettings } from '@pickle/protocol';
import { LiveKitRooms, STT_SAMPLE_RATE, TTS_SAMPLE_RATE, type RoomSession } from '@pickle/voice';
import type { AgentTransport } from './agent.js';

/** 끼어들 때 바로 멈추게 재생 줄은 짧게 둔다. */
const QUEUE_MS = 200;

export function createLiveKitTransport(settings: LiveKitSettings): AgentTransport {
  const rooms = new LiveKitRooms(settings);
  return {
    createRoom: (room) => rooms.createRoom(room),
    deleteRoom: (room) => rooms.deleteRoom(room),
    async join(roomName, identity) {
      const token = new AccessToken(settings.apiKey, settings.apiSecret, { identity });
      token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true });
      return joinRoom(settings.url, await token.toJwt());
    },
  };
}

async function joinRoom(url: string, jwt: string): Promise<RoomSession & { onMuted(listener: () => void): void }> {
  const room = new Room();
  const participant: Array<(identity: string, joined: boolean) => void> = [];
  const audio: Array<(pcm: Int16Array, identity: string) => void> = [];
  const muted: Array<() => void> = [];
  const status: Array<(identity: string, status: string) => void> = [];
  const read = async (track: RemoteTrack, identity: string, isMuted: () => boolean) => {
    for await (const frame of new AudioStream(track, { sampleRate: STT_SAMPLE_RATE, numChannels: 1 })) {
      // 음소거한 트랙은 무음이 올 수 있다. 침묵으로 세지 않게 버린다.
      if (!isMuted()) for (const l of audio) l(new Int16Array(frame.data), identity);
    }
  };
  // connect 전에 걸어야 이미 있는 트랙도 놓치지 않는다.
  room.on(RoomEvent.TrackSubscribed, (track, publication, p) => {
    if (track.kind === TrackKind.KIND_AUDIO) void read(track, p.identity, () => !!publication.muted).catch((e) => console.warn('[voice] 소리 받기 실패', errorKind(e)));
  });
  room.on(RoomEvent.TrackMuted, () => {
    for (const l of muted) l();
  });
  room.on(RoomEvent.ParticipantAttributesChanged, (changed, p) => {
    const value = changed['sip.callStatus'];
    if (value) for (const l of status) l(p.identity, value);
  });
  room.on(RoomEvent.ParticipantConnected, (p) => {
    for (const l of participant) l(p.identity, true);
  });
  room.on(RoomEvent.ParticipantDisconnected, (p) => {
    for (const l of participant) l(p.identity, false);
  });
  // 연결을 게시와 구독으로 나눈다. 하나로 쓰면 offer 의 미디어 칸마다 ICE 후보가 실려, 망 인터페이스가 서너 개면
  // LiveKit 의 한도(offer 하나에 256개)를 넘는다. 거절된 offer 의 트랙은 게시되지 않아 상대에게 소리가 가지 않는다.
  // `singlePeerConnection` 은 rtc-node 1.2.4 의 타입에 없고 네이티브 모듈로는 그대로 넘어간다.
  const options = { autoSubscribe: true, dynacast: false, singlePeerConnection: false };
  await room.connect(url, jwt, options);
  const source = new AudioSource(TTS_SAMPLE_RATE, 1, QUEUE_MS);
  const track = LocalAudioTrack.createAudioTrack('agent', source);
  await room.localParticipant!.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));

  return {
    participants: () => [...room.remoteParticipants.values()].map((p) => p.identity),
    onParticipant: (listener) => void participant.push(listener),
    onAudio: (listener) => void audio.push(listener),
    onMuted: (listener) => void muted.push(listener),
    callStatus: (identity) => room.remoteParticipants.get(identity)?.attributes['sip.callStatus'],
    onCallStatus: (listener) => void status.push(listener),
    async play(frames, signal) {
      let sent = 0;
      const stop = () => source.clearQueue();
      signal.addEventListener('abort', stop, { once: true });
      try {
        for await (const frame of frames) {
          if (signal.aborted) break;
          await source.captureFrame(new AudioFrame(frame, TTS_SAMPLE_RATE, 1, frame.length));
          sent += frame.length;
        }
        if (!signal.aborted) await source.waitForPlayout();
      } finally {
        signal.removeEventListener('abort', stop);
      }
      return signal.aborted ? Math.max(0, sent - Math.round((source.queuedDuration / 1000) * TTS_SAMPLE_RATE)) : sent;
    },
    async sendDtmf(digit) {
      // RFC 4733 의 사건 번호: 0~9, `*`=10, `#`=11.
      await room.localParticipant!.publishDtmf('0123456789*#'.indexOf(digit), digit);
    },
    async leave() {
      await source.close();
      await room.disconnect();
    },
  };
}
