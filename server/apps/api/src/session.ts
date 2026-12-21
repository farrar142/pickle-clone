import { createHash, createHmac } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import type { Config } from './config.js';

const enc = (s: string) => new TextEncoder().encode(s);

export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * 갱신 토큰은 (세션, 세대)에서 결정적으로 만든다: `{sessionId}.{HMAC}`.
 * 같은 세대의 토큰은 언제 만들어도 같아서, 동시 갱신에서 진 쪽에도 이긴 쪽과 같은 새 토큰을 돌려줄 수 있다.
 */
export function refreshToken(config: Config, sessionId: string, gen: number): string {
  const mac = createHmac('sha256', config.sessionJwtSecret).update(`refresh:${sessionId}:${gen}`).digest('base64url');
  return `${sessionId}.${mac}`;
}

/** 갱신 토큰에서 세션 id 를 꺼낸다. 꼴이 틀리면 null. */
export function sessionIdOfRefresh(token: string): string | null {
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/.exec(token);
  return m ? m[1]! : null;
}

export async function signAccessToken(config: Config, userId: string, sessionId: string, nowMs: number): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  return new SignJWT({ typ: 'access', sid: sessionId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt(iat)
    .setExpirationTime(iat + config.accessTokenTtlSeconds)
    .sign(enc(config.sessionJwtSecret));
}

export type AccessCheck = { ok: true; userId: string; sessionId: string; expiresAtMs: number } | { ok: false; reason: 'expired' | 'invalid' };

export async function verifyAccessToken(config: Config, token: string, nowMs: number): Promise<AccessCheck> {
  try {
    const { payload } = await jwtVerify(token, enc(config.sessionJwtSecret), { algorithms: ['HS256'], currentDate: new Date(nowMs) });
    if (payload.typ !== 'access' || typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return { ok: false, reason: 'invalid' };
    return { ok: true, userId: payload.sub, sessionId: payload.sid, expiresAtMs: (payload.exp ?? 0) * 1000 };
  } catch (e) {
    return { ok: false, reason: (e as { code?: string }).code === 'ERR_JWT_EXPIRED' ? 'expired' : 'invalid' };
  }
}
