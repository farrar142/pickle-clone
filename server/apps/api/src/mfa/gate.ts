// 로그인 수단을 통과한 뒤의 한 곳: 2단계를 켠 계정은 세션 대신 2단계를 받는다.
import { randomUUID } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { mfaBackupCodes, mfaChallenges, mfaSettings, passkeys, verifiedPhones, type DbExecutor } from '@pickle/db';
import type { MfaMethod, MfaRequired } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { ApiError } from '../http.js';
import { issueSession, type DeviceInfo, type SessionMethod } from '../routes/issueSession.js';

export const CHALLENGE_TTL_MS = 10 * 60_000;

export interface Factors {
  totp: boolean;
  sms: boolean;
  /** 켠 것이 없으면 null. */
  defaultMethod: MfaMethod | null;
}

export async function factorsOf(db: DbExecutor, userId: string): Promise<Factors> {
  const [row] = await db
    .select({ totp: mfaSettings.totpSecret, sms: mfaSettings.smsEnabledAt, chosen: mfaSettings.defaultMethod, phone: verifiedPhones.userId })
    .from(mfaSettings)
    .leftJoin(verifiedPhones, eq(verifiedPhones.userId, mfaSettings.userId))
    .where(eq(mfaSettings.userId, userId));
  const totp = !!row?.totp;
  const sms = !!row?.sms && !!row.phone;
  const chosen = row?.chosen === 'sms' && sms ? 'sms' : row?.chosen === 'totp' && totp ? 'totp' : null;
  return { totp, sms, defaultMethod: chosen ?? (totp ? 'totp' : sms ? 'sms' : null) };
}

/**
 * 세션을 만들거나 2단계를 남긴다. `capable` 은 앱이 2단계 화면을 갖고 있다고 알린 것이다. 없는 앱에는 아무것도
 * 쓰지 않고 오류를 준다.
 */
export async function signIn(
  ctx: AppContext,
  userId: string,
  device: DeviceInfo,
  method: SessionMethod,
  capable: boolean,
  /** 켠 2단계가 없어도 복구 코드나 다른 기기의 승인을 받는다. */
  required = false,
): Promise<Awaited<ReturnType<typeof issueSession>> | MfaRequired> {
  const factors = await factorsOf(ctx.db, userId);
  if (!factors.defaultMethod && !required) return issueSession(ctx, userId, device, method);
  if (!capable) throw new ApiError(403, 'mfa_required', '2단계 인증을 켠 계정이에요. 앱을 새 판으로 올려 주세요.');
  const at = new Date(ctx.now());
  await ctx.db.delete(mfaChallenges).where(and(eq(mfaChallenges.userId, userId), lt(mfaChallenges.expiresAt, at)));
  const token = randomUUID();
  await ctx.db.insert(mfaChallenges).values({
    id: token, userId, deviceId: device.id, model: device.model, appVersion: device.appVersion, method,
    createdAt: at, expiresAt: new Date(at.getTime() + CHALLENGE_TTL_MS),
  });
  // 문자 코드로 들어왔으면 2단계에서 문자를 또 쓰지 않는다. 남는 수단이 없으면 복구 코드와 다른 기기 승인이다.
  const sms = factors.sms && method !== 'phone';
  const methods: MfaMethod[] = [...(factors.totp ? (['totp'] as const) : []), ...(sms ? (['sms'] as const) : [])];
  const defaultMethod = methods.find((m) => m === factors.defaultMethod) ?? methods[0] ?? 'totp';
  return { status: 'mfa_required', mfa: { token, methods, defaultMethod } };
}

/** 계정 복구: 새 로그인 수단(패스키)과 기다리던 로그인을 버린다. 2단계 설정은 남는다. */
export async function dropSignInMethods(tx: DbExecutor, userId: string): Promise<void> {
  await tx.delete(passkeys).where(eq(passkeys.userId, userId));
  await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
}

/** 서버 관리자가 복구해 주는 계정: 잃은 2단계 수단 없이 들어올 수 있게 2단계를 끈다. */
export async function resetMfa(tx: DbExecutor, userId: string): Promise<void> {
  await tx.delete(mfaSettings).where(eq(mfaSettings.userId, userId));
  await tx.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
}
