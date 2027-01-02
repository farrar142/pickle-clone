// 목록에 없는 서비스의 연결 부탁(명세 21 §16.10). 앱의 단추와 채팅의 `request_service` 가 함께 쓴다.
import { count, eq } from 'drizzle-orm';
import { connectionRequests, users, type Db } from '@pickle/db';

const NAME_MAX = 50;
/** 한 사람이 남길 수 있는 서비스의 수. */
export const CONNECTION_REQUESTS_MAX = 50;

/** 남길 수 있는 이름. 없거나 길면 빈 글. */
export function requestName(raw: string): string {
  const name = raw.replace(/\s+/g, ' ').trim();
  return name.length > NAME_MAX ? '' : name;
}

/** 남긴다. 같은 이름은 한 번이다. 상한에 닿았으면 false. */
export async function addConnectionRequest(db: Db, userId: string, name: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    // 동시에 눌러도 상한을 넘지 않게 한 사람의 것을 차례로 센다.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
    const [have] = await tx.select({ n: count() }).from(connectionRequests).where(eq(connectionRequests.userId, userId));
    if (have!.n >= CONNECTION_REQUESTS_MAX) return false;
    await tx.insert(connectionRequests).values({ userId, name, createdAt: now }).onConflictDoNothing();
    return true;
  });
}
