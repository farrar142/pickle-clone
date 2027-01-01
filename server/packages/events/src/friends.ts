// 친구 = 서로 연락처에 넣은 두 사람(명세 21 §6). 생일과 추천 친구(§16.16)가 이 위에 있다.
import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '@pickle/db';
import { DEFAULT_TIME_ZONE } from '@pickle/protocol';

/** 맞춤표의 이름으로 쓴다: `a` 가 `b` 를 친구로 볼 수 있다(서로 넣었고, 차단이 없고, 상대 계정이 살아 있다). */
const friendsView = sql`
  SELECT a.id AS contact_id, a.user_id, a.peer_user_id AS peer_id, a.alias
  FROM contacts a
  JOIN contacts b ON b.user_id = a.peer_user_id AND b.peer_user_id = a.user_id
  JOIN users p ON p.id = a.peer_user_id AND p.deleted_at IS NULL AND p.deleting_at IS NULL AND p.suspended_at IS NULL
  WHERE NOT EXISTS (
    SELECT 1 FROM blocks k
    WHERE (k.user_id = a.user_id AND k.peer_user_id = a.peer_user_id) OR (k.user_id = a.peer_user_id AND k.peer_user_id = a.user_id)
  )`;

/**
 * `u` 가 `today` 에 성인이다(한국은 19세, 그 밖은 18세부터). 생년월일이 없으면 성인으로 보지 않는다.
 * apps/api 의 `isAdult` 와 같은 기준이다.
 */
const adult = (today: SQL) =>
  sql`coalesce(u.birth_date <= (${today} - make_interval(years => CASE WHEN u.country = 'KR' THEN 19 ELSE 18 END)), false)`;

export interface FriendBirthday {
  contactId: string;
  name: string;
  month: number;
  day: number;
}

/** 친구의 생일. 보이기로 한 친구만이고 해는 내주지 않는다. `today`(YYYY-MM-DD)에서 가까운 것부터. */
export async function friendBirthdays(db: DbExecutor, userId: string, today: string): Promise<FriendBirthday[]> {
  const res = await db.execute(sql`
    SELECT f.contact_id AS "contactId", f.alias AS name, extract(month FROM u.birth_date)::int AS month, extract(day FROM u.birth_date)::int AS day
    FROM (${friendsView}) f JOIN users u ON u.id = f.peer_id
    WHERE f.user_id = ${userId} AND u.birth_date IS NOT NULL AND coalesce(u.birthday_visible, ${adult(sql`${today}::date`)})
    ORDER BY (to_char(u.birth_date, 'MM-DD') < ${today.slice(5)}), to_char(u.birth_date, 'MM-DD'), f.alias`);
  return res.rows as unknown as FriendBirthday[];
}

/** 알릴 생일 하나. `userId` 가 받는 사람이고 `year` 는 받는 사람의 오늘의 해다. */
export interface BirthdayDue {
  userId: string;
  peerId: string;
  year: number;
}

/** 오늘(받는 사람의 시간대, 9시부터) 생일인 친구. 2월 29일은 평년에 28일로 본다. DB 가 모르는 시간대 이름은 기본 시간대로 본다. */
export async function birthdaysDue(db: DbExecutor, now: Date): Promise<BirthdayDue[]> {
  const res = await db.execute(sql`
    WITH mine AS (
      SELECT p.id, (${now.toISOString()}::timestamptz AT TIME ZONE coalesce(z.name, ${DEFAULT_TIME_ZONE})) AS local
      FROM users p LEFT JOIN pg_timezone_names z ON z.name = p.timezone
      WHERE p.deleted_at IS NULL
    )
    SELECT f.user_id AS "userId", f.peer_id AS "peerId", extract(year FROM m.local)::int AS year
    FROM (${friendsView}) f
    JOIN mine m ON m.id = f.user_id
    JOIN users u ON u.id = f.peer_id
    WHERE extract(hour FROM m.local) >= 9 AND coalesce(u.birthday_visible, ${adult(sql`m.local::date`)}) AND (
      to_char(u.birth_date, 'MM-DD') = to_char(m.local, 'MM-DD')
      OR (to_char(u.birth_date, 'MM-DD') = '02-29' AND to_char(m.local, 'MM-DD') = '02-28' AND extract(day FROM m.local::date + 1) = 1)
    )`);
  return res.rows as unknown as BirthdayDue[];
}

const SUGGESTIONS_MAX = 20;

export interface FriendSuggestion {
  userId: string;
  name: string | null;
  contactId: string | null;
  /** 함께 아는 친구의 수. */
  mutual: number;
}

/**
 * 친구의 친구. 「추천에 나 보이기」를 켠 성인만 나온다. 이미 넣었거나, 나에게 요청했거나, 내가 차단했거나 넘긴 사람은 빠진다.
 * 상대의 차단은 거절과 구별되지 않게 여기서 보지 않는다.
 */
export async function friendSuggestions(db: DbExecutor, userId: string, today: string): Promise<FriendSuggestion[]> {
  const res = await db.execute(sql`
    SELECT g.peer_id AS "userId", u.name, p.contact_id AS "contactId", count(DISTINCT f.peer_id)::int AS mutual
    FROM (${friendsView}) f
    JOIN (${friendsView}) g ON g.user_id = f.peer_id AND g.peer_id <> f.user_id
    JOIN users u ON u.id = g.peer_id
    JOIN pickles p ON p.user_id = g.peer_id
    WHERE f.user_id = ${userId}
      AND u.suggest_me IS NOT FALSE AND ${adult(sql`${today}::date`)}
      AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.user_id = f.user_id AND c.peer_user_id = g.peer_id)
      AND NOT EXISTS (SELECT 1 FROM friend_requests r WHERE r.from_user_id = g.peer_id AND r.to_user_id = f.user_id AND r.state IN ('pending', 'declined'))
      AND NOT EXISTS (SELECT 1 FROM dismissed_suggestions d WHERE d.user_id = f.user_id AND d.peer_user_id = g.peer_id)
      AND NOT EXISTS (SELECT 1 FROM blocks k WHERE k.user_id = f.user_id AND k.peer_user_id = g.peer_id)
    GROUP BY g.peer_id, u.name, p.contact_id
    ORDER BY mutual DESC, g.peer_id
    LIMIT ${SUGGESTIONS_MAX}`);
  return res.rows as unknown as FriendSuggestion[];
}
