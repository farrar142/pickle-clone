import { jwtVerify, SignJWT } from 'jose';

const enc = (secret: string) => new TextEncoder().encode(secret);

/** 초대 확인이 돌려주는 토큰. 초대 id 를 담고 짧게 산다. 초대 자체의 소모는 가입 때 조건부 UPDATE 로 한다. */
export async function signInviteToken(secret: string, inviteId: string, ttlSeconds: number, nowMs: number): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  return new SignJWT({ typ: 'invite', inv: inviteId }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt(iat).setExpirationTime(iat + ttlSeconds).sign(enc(secret));
}

/** 유효하면 초대 id, 아니면 null. */
export async function verifyInviteToken(secret: string, token: string, nowMs: number): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, enc(secret), { algorithms: ['HS256'], currentDate: new Date(nowMs) });
    return payload.typ === 'invite' && typeof payload.inv === 'string' ? payload.inv : null;
  } catch {
    return null;
  }
}
