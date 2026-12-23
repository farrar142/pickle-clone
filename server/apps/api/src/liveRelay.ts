import { createHmac } from 'node:crypto';
import type { IceServer, MediaRelay } from '@pickle/protocol';

/**
 * 자체 coturn 의 시한부 자격(`use-auth-secret`, 넷째 조각 명세 §4): 이름 `만료초:userId.requestId`, 비밀번호는 그 이름의 HMAC-SHA1.
 */
export class CoturnRelay implements MediaRelay {
  constructor(
    private readonly urls: string[],
    private readonly secret: string,
  ) {}

  async issue(o: { userId: string; requestId: string; expiresAt: Date }): Promise<IceServer[]> {
    const username = `${Math.floor(o.expiresAt.getTime() / 1000)}:${o.userId}.${o.requestId}`;
    const credential = createHmac('sha1', this.secret).update(username).digest('base64');
    return [{ urls: this.urls, username, credential }];
  }
}
