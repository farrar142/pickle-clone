// 문제 신고 `/v1/reports`(§10). 대화·통화 기록·화면 내용은 붙이지 않는다. 로그에는 본문을 남기지 않는다.
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { reports, users } from '@pickle/db';
import { REPORT_BODY_MAX, REPORT_BODY_MIN, REPORT_KINDS, REPORTS_PER_DAY, type ReportKind } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const MESSAGE_MAX = 4000;
const DEVICE_MAX = 100;

/** 글이 아니거나 비면 null, 길면 자른다. */
const clip = (v: unknown, max: number): string | null => (typeof v === 'string' && v.replaceAll('\0', '').trim() ? v.replaceAll('\0', '').trim().slice(0, max) : null);

export function registerReportRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.post('/v1/reports', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const raw = (req.body ?? {}) as Record<string, unknown>;
    const kind = REPORT_KINDS.find((k): k is ReportKind => k === raw.kind);
    const body = typeof raw.body === 'string' ? raw.body.replaceAll('\0', '').trim() : '';
    const length = [...body].length;
    if (!kind || length < REPORT_BODY_MIN || length > REPORT_BODY_MAX) {
      return sendError(reply, new ApiError(400, 'invalid_request', `설명은 ${REPORT_BODY_MIN}~${REPORT_BODY_MAX}자로 적어 주세요.`));
    }
    const userId = req.auth!.userId;
    const now = new Date(ctx.now());
    const id = await db.transaction(async (tx) => {
      // 사용자 행을 잠가 하루 한도를 동시에 넘기지 못하게 한다.
      const [u] = await tx.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).for('update');
      const tz = u!.timezone;
      const [today] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(reports)
        .where(and(eq(reports.userId, userId), sql`(${reports.createdAt} AT TIME ZONE ${tz})::date = (${now.toISOString()}::timestamptz AT TIME ZONE ${tz})::date`));
      if (today!.n >= REPORTS_PER_DAY) return null;
      const [row] = await tx
        .insert(reports)
        .values({ userId, kind, body, messageText: clip(raw.messageText, MESSAGE_MAX), appVersion: clip(raw.appVersion, DEVICE_MAX), os: clip(raw.os, DEVICE_MAX), model: clip(raw.model, DEVICE_MAX), createdAt: now })
        .returning({ id: reports.id });
      return row!.id;
    });
    if (!id) return sendError(reply, new ApiError(429, 'report_limit', `신고는 하루에 ${REPORTS_PER_DAY}건까지 보낼 수 있어요.`));
    // 운영자 알림: 본문 없이.
    req.log.warn({ reportId: id, kind }, '문제 신고가 들어왔다');
    return reply.status(201).send({ id });
  });
}
