import { and, eq } from 'drizzle-orm';
import type { Db } from './client.js';
import { authIdentities, users } from './schema.js';

export const SELF_PROVIDER = 'self';
/** 셀프 서버의 접속 코드 계정은 하나다. */
const SELF_SUBJECT = 'owner';

/** 접속 코드 계정의 id. 없으면 만든다. setup(첫 기동)과 접속 코드 로그인이 함께 쓴다. */
export async function ensureSelfOwner(db: Db): Promise<string> {
  const find = async () => {
    const [row] = await db
      .select({ userId: authIdentities.userId })
      .from(authIdentities)
      .where(and(eq(authIdentities.provider, SELF_PROVIDER), eq(authIdentities.subject, SELF_SUBJECT)))
      .limit(1);
    return row?.userId ?? null;
  };
  const known = await find();
  if (known) return known;
  try {
    return await db.transaction(async (tx) => {
      const [user] = await tx.insert(users).values({ onboardingStep: 'terms' }).returning({ id: users.id });
      await tx.insert(authIdentities).values({ userId: user!.id, provider: SELF_PROVIDER, subject: SELF_SUBJECT, email: null });
      return user!.id;
    });
  } catch (e) {
    // 두 기기가 처음에 동시에 들어왔다면 진 쪽은 이긴 쪽의 계정을 쓴다.
    const winner = await find();
    if (winner) return winner;
    throw e;
  }
}
