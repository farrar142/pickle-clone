// LiveKit 의 방 만들기·토큰·지우기(명세 07 §4). 관리 키는 api 와 음성 에이전트만 갖는다.
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import type { RoomService } from './index.js';

/** 토큰 만료는 처음 들어갈 때만 따진다(다시 잇기에는 영향이 없다). */
const TOKEN_TTL_SECONDS = 600;
/** 아무도 들어오지 않았거나 모두 나간 방은 LiveKit 이 치운다. */
const EMPTY_TIMEOUT_SECONDS = 120;
const REQUEST_TIMEOUT_SECONDS = 5;

export class LiveKitRooms implements RoomService {
  private readonly client: RoomServiceClient;

  constructor(private readonly settings: { url: string; apiKey: string; apiSecret: string }) {
    this.client = new RoomServiceClient(settings.url, settings.apiKey, settings.apiSecret, { requestTimeout: REQUEST_TIMEOUT_SECONDS });
  }

  async createRoom(room: string): Promise<void> {
    await this.client.createRoom({ name: room, emptyTimeout: EMPTY_TIMEOUT_SECONDS });
  }

  async token(room: string, identity: string): Promise<string> {
    const token = new AccessToken(this.settings.apiKey, this.settings.apiSecret, { identity, ttl: TOKEN_TTL_SECONDS });
    token.addGrant({ roomJoin: true, room, canPublish: true, canPublishSources: [TrackSource.MICROPHONE], canSubscribe: true, canPublishData: false });
    return token.toJwt();
  }

  async deleteRoom(room: string): Promise<void> {
    try {
      await this.client.deleteRoom(room);
    } catch (e) {
      if ((e as { code?: unknown }).code !== 'not_found') throw e;
    }
  }
}
