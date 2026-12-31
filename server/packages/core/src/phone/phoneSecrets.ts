// `phone_call.secrets`(명세 21 §9): 사이트 없이 맡긴 항목만 카드에 올린다. 값은 여기서 열지 않는다.
import type { Db } from '@pickle/db';
import type { PhoneSecret } from '@pickle/protocol';
import { anywhereItems, pickAnywhere } from '../purchase/vaultAnywhere.js';

const MAX = 3;
export const SECRETS_ERROR = `secrets 에는 저장된 비밀 가운데 「어느 사이트에서나」인 것과 한 번 쓸 값의 식별자만 ${MAX}개까지 넣는다. 그런 값이 없으면 request_secret(anywhere: true)로 먼저 받는다.`;
export const SECRETS_FALLBACK = '그 값은 전화에서 누를 수 없어요. 「특정 사이트에서만 사용」을 끈 비밀 정보만 누를 수 있어요.';

export async function phoneSecrets(db: Db, userId: string, now: Date, input: unknown): Promise<{ secrets: PhoneSecret[] } | { error: true }> {
  const raw = (input as { secrets?: unknown } | undefined)?.secrets ?? [];
  if (!Array.isArray(raw) || raw.length > MAX || raw.some((r) => typeof r !== 'string')) return { error: true };
  if (raw.length === 0) return { secrets: [] };
  const picked = pickAnywhere(await anywhereItems(db, userId, now), (raw as string[]).map((r) => r.replace(/^\[|\]$/g, '').trim()));
  return 'missing' in picked ? { error: true } : { secrets: picked.items };
}
