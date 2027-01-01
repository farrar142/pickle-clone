import { eq } from 'drizzle-orm';
import { vaultKeys } from '@pickle/db';
import type { AppContext } from '../app.js';
import { ApiError } from '../http.js';

/** 암호화 키가 있고 접근이 켜져 있어야 계정 연결을 시작한다. */
export async function accessibleVaultKey(ctx: AppContext, userId: string) {
  const [key] = await ctx.db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
  if (!key) throw new ApiError(409, 'key_required', '암호화 키가 필요해요.');
  const delegations = await ctx.vault!.secrets.query({ userId, keyIds: [key.keyId] }).catch(() => null);
  if (!delegations) throw new ApiError(503, 'vault_unreachable', '보안 서버에 닿지 않아요. 잠시 뒤에 다시 해 주세요.');
  if (!delegations.delegations.some((d) => d.present)) throw new ApiError(409, 'access_off', '접근이 꺼져 있어요.');
  return key;
}
