// 오래 쓰지 않은 계정의 번호 로그인은 한 번 더 확인한다(명세 21 §16.27).
import { and, eq, gt, isNull, max, ne, or } from 'drizzle-orm';
import { authIdentities, devices, mfaBackupCodes, passkeys, sessions, users, type DbExecutor } from '@pickle/db';
import type { AppContext } from '../app.js';
import { ApiError } from '../http.js';
import { factorsOf } from '../mfa/gate.js';
import { PASSWORD_PROVIDER } from '../password/request.js';
import { PHONE_PROVIDER } from '../routes/verifiedPhone.js';

/** 번호 말고 이 서버에서 들어올 수 있는 로그인 수단. 없으면 null. */
async function otherLogin(ctx: AppContext, tx: DbExecutor, userId: string): Promise<string | null> {
  const { loginMethods, oidc, passkey } = ctx.config;
  const providers = (await tx.select({ provider: authIdentities.provider }).from(authIdentities).where(and(eq(authIdentities.userId, userId), ne(authIdentities.provider, PHONE_PROVIDER)))).map((r) => r.provider);
  const external = loginMethods.includes('oidc') ? oidc.find((p) => providers.includes(p.subjectKey)) : undefined;
  if (external) return external.buttons[0]?.id ?? 'oidc';
  if (loginMethods.includes('password') && providers.includes(PASSWORD_PROVIDER)) return 'password';
  if (passkey && (await tx.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, userId)).limit(1)).length > 0) return 'passkey';
  return null;
}

/**
 * 번호만으로 바로 들어오지 못하는지 본다. 다른 로그인 수단이 있으면 그쪽을 알려 던진다. 2단계를 거쳐야 하면
 * true. 번호뿐인 계정에 남은 복구 코드도 로그인한 다른 기기도 없으면 지금처럼 들어온다.
 */
export async function needsSecondStep(ctx: AppContext, tx: DbExecutor, userId: string, deviceId: string): Promise<boolean> {
  const [seen] = await tx
    .select({ created: users.createdAt, device: max(devices.lastSeenAt), session: max(sessions.rotatedAt) })
    .from(users)
    .leftJoin(devices, eq(devices.userId, users.id))
    .leftJoin(sessions, eq(sessions.userId, users.id))
    .where(eq(users.id, userId))
    .groupBy(users.id);
  // 로그인한 적이 남지 않은 계정만 만든 때로 본다.
  const last = (seen!.device ?? seen!.session) ? Math.max(...[seen!.device, seen!.session].map((d) => (d ? new Date(d).getTime() : 0))) : seen!.created.getTime();
  if (ctx.now() - last < ctx.config.phoneLoginDormantDays * 86_400_000) return false;
  // 2단계를 켠 계정은 `signIn` 이 2단계를 남긴다.
  if ((await factorsOf(tx, userId)).defaultMethod) return false;
  const login = await otherLogin(ctx, tx, userId);
  if (login) throw new ApiError(403, 'number_login_other', '오랜만이에요. 이 계정에서 쓰던 다른 방법으로 로그인해 주세요.', { login });
  const [code] = await tx.select({ userId: mfaBackupCodes.userId }).from(mfaBackupCodes).where(and(eq(mfaBackupCodes.userId, userId), isNull(mfaBackupCodes.usedAt))).limit(1);
  if (code) return true;
  const [session] = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date(ctx.now())), or(isNull(sessions.deviceId), ne(sessions.deviceId, deviceId))))
    .limit(1);
  return !!session;
}
