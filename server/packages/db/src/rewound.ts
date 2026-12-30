// 되돌린 말(명세 18 §5)은 대화에 없는 것이다. `messages` 를 읽는 곳은 이 조건을 SQL 에 둔다(`scripts/ci/rewound.mjs` 가 본다).
import { isNull, sql, type SQL } from 'drizzle-orm';
import { messages } from './schema.js';

export const notRewound: SQL = isNull(messages.rewoundAt);

/** 직접 쓴 SQL 에서 `messages` 의 별칭으로 쓴다. */
export const notRewoundSql = (alias: string): SQL => sql.raw(`${alias}.rewound_at IS NULL`);
