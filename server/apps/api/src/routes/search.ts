// 지난 대화 검색과 날짜(명세 16 §4). 색인 없이 그 사용자의 것만 훑는다. 검색어가 접근 기록에 남지 않게 POST 본문으로 받는다.
import { eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { users, notRewoundSql } from '@pickle/db';
import { peerLabels, peerNameOf } from '@pickle/events';
import { SEARCH_PAGE, SEARCH_QUERY_MAX, SEARCH_WORD_MIN, type SearchDayResponse, type SearchDaysResponse, type SearchHit, type SearchResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { snippetOf } from '../searchText.js';

type Source = 'chat' | 'peer' | 'errand' | 'line' | 'call' | 'inboundLine' | 'inbound';
/** 찾는 글과 그 시각을 받아 조건을 만든다. */
type Filter = (text: SQL, at: SQL) => SQL;

interface Row extends Record<string, unknown> {
  source: Source;
  /** 쪽 넘김의 둘째 기준. 같은 시각의 결과를 가른다. */
  key: string;
  at: Date | string;
  ref: string;
  num: string | number | null;
  sender: string | null;
  text: string | null;
  name: string | null;
  contact: string | null;
  other: string | null;
}

/** 시각은 ms 로 자른다: 커서(JS 시각)와 비교가 어긋나지 않게. */
const ms = (at: SQL) => sql`date_trunc('milliseconds', ${at})`;

/** 원천 SELECT 의 열. 원천은 열 이름을 붙이지 않는 것이 있어 쓰는 곳에서 붙인다. */
const COLUMNS = sql.raw('(source, key, at, ref, num, sender, text, name, contact, other)');

/** 원천별 SELECT. 모두 그 사용자에게 보이고 지우지 않은 것만 읽는다. */
function sources(userId: string): Record<Source, (where: Filter) => SQL> {
  const me = sql`${userId}::uuid`;
  const errandJoin = sql`
    LEFT JOIN contacts c ON c.user_id = ${me} AND c.peer_user_id = CASE WHEN e.requester_id = ${me} THEN e.responder_id ELSE e.requester_id END`;
  const other = sql`CASE WHEN e.requester_id = ${me} THEN e.responder_id ELSE e.requester_id END`;
  // 차단당한 쪽이 연 용건은 받는 쪽에 없는 것이다. 지우기와 바꾼 이름은 쪽마다 따로다(명세 16 §9).
  const visibleErrand = sql`((e.requester_id = ${me} AND e.requester_deleted_at IS NULL) OR (e.responder_id = ${me} AND NOT e.no_redeliver AND e.responder_deleted_at IS NULL))`;
  const myTitle = sql`CASE WHEN e.requester_id = ${me} THEN e.requester_title ELSE e.responder_title END`;
  // 전화 기록 목록과 같은 것: 지웠거나 카드에서 멈춘 것은 전화가 아니다.
  const visibleCall = sql`p.user_id = ${me} AND p.deleted_at IS NULL AND p.status <> 'awaiting_approval' AND (p.status <> 'cancelled' OR p.called_at IS NOT NULL)`;
  const callAt = sql`coalesce(p.called_at, p.created_at)`;
  const inboundFrom = sql`phone_inbound i LEFT JOIN phone_calls p ON p.id = i.phone_call_id AND p.deleted_at IS NULL`;
  const visibleInbound = sql`i.user_id = ${me} AND i.ended_at IS NOT NULL`;
  return {
    chat: (where) => {
      const text = sql`CASE WHEN m.kind = 'file' THEN m.body->>'name' ELSE m.body->>'text' END`;
      return sql`SELECT 'chat' AS source, 'a' || lpad(m.seq::text, 19, '0') AS key, ${ms(sql`m.created_at`)} AS at, m.id AS ref, m.seq AS num, m.role AS sender, ${text} AS text, NULL AS name, NULL::uuid AS contact, NULL::uuid AS other
        FROM messages m WHERE m.user_id = ${me} AND m.seq IS NOT NULL AND ${notRewoundSql('m')} AND m.kind IN ('text', 'file') AND ${where(text, sql`m.created_at`)}`;
    },
    peer: (where) => sql`SELECT 'peer', 'c' || e.id || lpad(pm.n::text, 10, '0'), ${ms(sql`pm.created_at`)}, e.id, pm.n, CASE WHEN pm.sender_id = ${me} THEN 'me' ELSE 'peer' END, pm.text, c.alias, c.id, ${other}
      FROM peer_errands e JOIN peer_messages pm ON pm.errand_id = e.id ${errandJoin}
      WHERE ${visibleErrand} AND ${where(sql`pm.text`, sql`pm.created_at`)}`,
    // 인용은 요청자의 것만 찾고 보인다.
    errand: (where) => sql`SELECT 'errand', 'b' || e.id, ${ms(sql`e.created_at`)}, e.id, NULL::bigint, CASE WHEN e.requester_id = ${me} THEN 'me' ELSE 'peer' END,
        concat_ws(' · ', ${myTitle}, CASE WHEN e.requester_id = ${me} THEN e.quote ELSE (SELECT f.text FROM peer_messages f WHERE f.errand_id = e.id ORDER BY f.n LIMIT 1) END), c.alias, c.id, ${other}
      FROM peer_errands e ${errandJoin}
      WHERE ${visibleErrand} AND ${where(sql`concat_ws(' ', ${myTitle}, c.alias, CASE WHEN e.requester_id = ${me} THEN e.quote END)`, sql`e.created_at`)}`,
    line: (where) => sql`SELECT 'line', 'e' || p.id || lpad(l.seq::text, 10, '0'), ${ms(sql`l.created_at`)}, p.id, l.seq, l.speaker, l.text, p.label, NULL::uuid, NULL::uuid
      FROM phone_calls p JOIN phone_lines l ON l.phone_call_id = p.id WHERE ${visibleCall} AND ${where(sql`l.text`, sql`l.created_at`)}`,
    call: (where) => sql`SELECT 'call', 'd' || p.id, ${ms(callAt)}, p.id, NULL::bigint, NULL, coalesce(p.title, p.label), p.label, NULL::uuid, NULL::uuid
      FROM phone_calls p WHERE ${visibleCall} AND ${where(sql`concat_ws(' ', p.label, p.title)`, callAt)}`,
    inboundLine: (where) => sql`SELECT 'inboundLine', 'g' || i.id || lpad(l.seq::text, 10, '0'), ${ms(sql`l.created_at`)}, i.id, l.seq, l.speaker, l.text, p.label, NULL::uuid, NULL::uuid
      FROM ${inboundFrom} JOIN phone_inbound_lines l ON l.inbound_id = i.id WHERE ${visibleInbound} AND ${where(sql`l.text`, sql`l.created_at`)}`,
    inbound: (where) => sql`SELECT 'inbound', 'f' || i.id, ${ms(sql`i.started_at`)}, i.id, NULL::bigint, NULL, p.label, p.label, NULL::uuid, NULL::uuid
      FROM ${inboundFrom} WHERE ${visibleInbound} AND ${where(sql`p.label`, sql`i.started_at`)}`,
  };
}

/** `%`·`_`·`\` 는 글자다. 아이폰·맥의 파일 이름(NFD)도 맞도록 양쪽을 NFC 로 맞춘다. */
const containsAll = (words: string[]): Filter => (text) =>
  sql.join(
    words.map((w) => sql`normalize(${text}, NFC) ILIKE ${`%${w.replace(/[\\%_]/g, '\\$&')}%`}`),
    sql` AND `,
  );

/** 낱말들. 2자 미만이 있거나 너무 길면 null. */
function parseQuery(q: unknown): string[] | null {
  if (typeof q !== 'string' || q.length > SEARCH_QUERY_MAX) return null;
  const words = q.normalize('NFC').split(/\s+/u).filter(Boolean);
  return words.length && words.every((w) => [...w].length >= SEARCH_WORD_MIN) && !q.includes('\0') ? words : null;
}

const CURSOR = /^(\d{1,15}):([a-g][0-9a-f-]{1,60})$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 달력에 있는 날인지(2월 30일 같은 넘친 값은 거른다). */
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

export function registerSearchRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = { preHandler: requireAuth(ctx) };
  const invalid = new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

  const timeZoneOf = async (userId: string) => (await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)))[0]!.timezone;

  async function toHits(userId: string, rows: Row[], words: string[]): Promise<SearchHit[]> {
    // 연락처에서 지운 상대의 이름.
    const names = new Map<string, string>();
    for (const r of rows) if (r.other && !r.name && !names.has(r.other)) names.set(r.other, await peerNameOf(db, userId, r.other));
    const labels = await peerLabels(db, userId);
    return rows.map((r): SearchHit => {
      const base = { at: new Date(r.at).toISOString(), snippet: snippetOf(r.text ?? '', words) };
      const num = r.num === null ? null : Number(r.num);
      if (r.source === 'chat') return { kind: 'chat', ...base, seq: num!, from: r.sender === 'user' ? 'me' : 'pickle' };
      if (r.source === 'peer' || r.source === 'errand') {
        return { kind: 'peer', ...base, errandId: r.ref, n: num, contactId: r.contact, contactName: (r.other && labels.get(r.other)) || (r.name ?? names.get(r.other!)!), from: r.sender as 'me' | 'peer' };
      }
      return {
        kind: 'phone', ...base, phoneCallId: r.ref, line: num, name: r.name ?? '', from: r.sender as 'pickle' | 'other' | null,
        ...(r.source === 'inbound' || r.source === 'inboundLine' ? { inbound: true as const } : {}),
      };
    });
  }

  app.post('/v1/search', auth, async (req, reply) => {
    const { q, cursor } = (req.body ?? {}) as { q?: unknown; cursor?: unknown };
    const words = parseQuery(q);
    const after = typeof cursor === 'string' ? CURSOR.exec(cursor) : null;
    if (!words || (cursor !== undefined && !after)) return sendError(reply, invalid);
    const userId = req.auth!.userId;
    const match = containsAll(words);
    const all = sql.join(Object.values(sources(userId)).map((s) => s(match)), sql` UNION ALL `);
    const older = after ? sql`WHERE (at, key COLLATE "C") < (${new Date(Number(after[1])).toISOString()}::timestamptz, ${after[2]!})` : sql``;
    const { rows } = await db.execute<Row>(sql`SELECT * FROM (${all}) AS hits ${COLUMNS} ${older} ORDER BY at DESC, key COLLATE "C" DESC LIMIT ${SEARCH_PAGE + 1}`);
    const page = rows.slice(0, SEARCH_PAGE);
    const last = page.at(-1);
    const out: SearchResponse = {
      results: await toHits(userId, page, words),
      next: rows.length > SEARCH_PAGE && last ? `${new Date(last.at).getTime()}:${last.key}` : null,
    };
    return out;
  });

  app.get('/v1/search/days', auth, async (req, reply) => {
    const { month } = req.query as { month?: string };
    if (!month || !MONTH.test(month)) return sendError(reply, invalid);
    const userId = req.auth!.userId;
    const tz = await timeZoneOf(userId);
    const first = `${month}-01`;
    const inMonth: Filter = (_text, at) => sql`${at} >= (${first}::date)::timestamp AT TIME ZONE ${tz} AND ${at} < (${first}::date + interval '1 month') AT TIME ZONE ${tz}`;
    const s = sources(userId);
    // 카드 말풍선만 있는 날도 채팅에서 갈 수 있다.
    const chat = sql`SELECT m.created_at AS at FROM messages m WHERE m.user_id = ${userId}::uuid AND m.seq IS NOT NULL AND ${notRewoundSql('m')} AND ${inMonth(sql``, sql`m.created_at`)}`;
    const rest = sql.join([s.peer, s.call, s.inbound].map((source) => sql`SELECT at FROM (${source(inMonth)}) AS x ${COLUMNS}`), sql` UNION ALL `);
    const { rows } = await db.execute<{ day: string }>(
      sql`SELECT DISTINCT to_char(at AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day FROM (${chat} UNION ALL ${rest}) t ORDER BY day`,
    );
    const out: SearchDaysResponse = { days: rows.map((r) => r.day) };
    return out;
  });

  app.get('/v1/search/days/:date', auth, async (req, reply) => {
    const { date } = req.params as { date: string };
    if (!isDate(date)) return sendError(reply, invalid);
    const userId = req.auth!.userId;
    const tz = await timeZoneOf(userId);
    const start = sql`(${date}::date)::timestamp AT TIME ZONE ${tz}`;
    const onDay: Filter = (_text, at) => sql`${at} >= ${start} AND ${at} < (${date}::date + interval '1 day') AT TIME ZONE ${tz}`;
    // 그날 첫 말풍선, 없으면 그 뒤 첫 말풍선, 그것도 없으면 마지막 말풍선.
    const jump = await db.execute<{ seq: string | null }>(sql`SELECT coalesce(
      (SELECT seq FROM messages WHERE user_id = ${userId}::uuid AND seq IS NOT NULL AND rewound_at IS NULL AND created_at >= ${start} ORDER BY created_at, seq LIMIT 1),
      (SELECT seq FROM messages WHERE user_id = ${userId}::uuid AND seq IS NOT NULL AND rewound_at IS NULL ORDER BY seq DESC LIMIT 1)) AS seq`);
    const s = sources(userId);
    // 용건마다 그날의 마지막 말 한 줄, 전화마다 한 줄.
    const peer = await db.execute<Row>(sql`SELECT * FROM (SELECT DISTINCT ON (ref) * FROM (${s.peer(onDay)}) AS x ${COLUMNS} ORDER BY ref, num DESC) y ORDER BY at DESC`);
    const phone = await db.execute<Row>(sql`SELECT * FROM (${s.call(onDay)} UNION ALL ${s.inbound(onDay)}) AS x ${COLUMNS} ORDER BY at DESC`);
    const seq = jump.rows[0]?.seq;
    const out: SearchDayResponse = { seq: seq == null ? null : Number(seq), peer: await toHits(userId, peer.rows, []), phone: await toHits(userId, phone.rows, []) };
    return out;
  });
}
