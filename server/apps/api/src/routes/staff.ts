// 직원의 내용 열람(명세 21 §16.24). 직원이 설정된 서버에만 길이 있다.
// 열람 기록을 남긴 뒤에만 내용을 보이고, 비밀번호·카드 번호·인증번호는 가린다.
import { createHash, timingSafeEqual } from 'node:crypto';
import { desc, eq, inArray, and } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { messages, notRewound, pickles, staffAccessLogs, users } from '@pickle/db';
import { asksSecret, maskPrivate } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { AuthLimits, clientKey, MINUTE } from '../password/limits.js';

const SHOWN = 200;
const REASON_MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const page = (reply: FastifyReply, status: number, body: string) =>
  reply
    .code(status)
    .headers({ 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'", 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff' })
    .type('text/html; charset=utf-8')
    .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>열람</title>${body}`);

const FORM = `<form method="post" action="/staff/view"><p><label>피클 ID <input name="user" required></label></p><p><label>까닭 <input name="reason" required maxlength="${REASON_MAX}"></label></p><button>열람</button></form>`;

/** 직원 설정이 있는 서버에서만 부른다. Basic 인증의 이름과 키를 보고, 시도는 주소마다 세어 넘으면 맞는 키도 받지 않는다. */
export function staffGate(ctx: AppContext): (req: FastifyRequest, reply: FastifyReply) => Promise<string | null> {
  const staff = ctx.config.staff!;
  const limits = new AuthLimits(ctx.redis, ctx.now);
  return async (req, reply) => {
    const raw = /^Basic ([A-Za-z0-9+/=]+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (raw) await limits.check('staff-ip', clientKey(req.ip), 30, 10 * MINUTE);
    const pair = raw ? Buffer.from(raw, 'base64').toString('utf8') : '';
    const at = pair.indexOf(':');
    const name = pair.slice(0, Math.max(at, 0));
    const want = staff.get(name);
    if (want && timingSafeEqual(createHash('sha256').update(pair.slice(at + 1)).digest(), Buffer.from(want, 'hex'))) return name;
    void reply.header('www-authenticate', 'Basic realm="staff", charset="UTF-8"');
    await page(reply, 401, '<p>직원 인증이 필요해요</p>');
    return null;
  };
}

/** 브라우저가 저장한 인증으로 남의 페이지가 대신 여는 요청. */
export const crossSite = (req: FastifyRequest): boolean => {
  const site = req.headers['sec-fetch-site'];
  return !!site && site !== 'same-origin' && site !== 'none';
};

/** HTML 폼의 본문. 부른 범위(`register` 안)에만 건다. */
export const formParser = (scope: FastifyInstance): void => {
  scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
};

export function registerStaffRoutes(app: FastifyInstance, ctx: AppContext): void {
  const staff = ctx.config.staff;
  if (!staff) return;
  const { db, now } = ctx;
  const staffOf = staffGate(ctx);

  void app.register(async (scope) => {
    formParser(scope);

    scope.get('/staff', async (req, reply) => ((await staffOf(req, reply)) ? page(reply, 200, FORM) : reply));

    scope.post('/staff/view', async (req, reply) => {
      const name = await staffOf(req, reply);
      if (!name) return reply;
      // 브라우저가 저장한 인증으로 남의 페이지가 대신 여는 것을 막는다.
      if (crossSite(req)) return page(reply, 403, '<p>이 화면에서만 열 수 있어요</p>');
      const b = (req.body ?? {}) as Record<string, string | undefined>;
      const asked = (b.user ?? '').trim();
      const reason = (b.reason ?? '').trim().slice(0, REASON_MAX);
      if (!asked || !reason) return page(reply, 400, `<p>피클 ID 와 까닭을 적어 주세요</p>${FORM}`);
      const [found] = UUID.test(asked)
        ? await db.select({ id: users.id }).from(users).where(eq(users.id, asked))
        : await db.select({ id: pickles.userId }).from(pickles).where(inArray(pickles.contactId, [asked, asked.toUpperCase()]));
      if (!found) return page(reply, 404, `<p>없는 사용자예요</p>${FORM}`);
      // 기록이 먼저다. 남기지 못하면 여기서 던져 내용을 읽지 않는다.
      await db.insert(staffAccessLogs).values({ staff: name, targetUserId: found.id, reason, createdAt: new Date(now()) });
      const rows = await db
        .select({ role: messages.role, body: messages.body, at: messages.createdAt })
        .from(messages)
        .where(and(notRewound, eq(messages.userId, found.id), eq(messages.kind, 'text')))
        .orderBy(desc(messages.seq))
        .limit(SHOWN);
      let secretAsked = false;
      const lines = rows.reverse().map((r) => {
        const text = String((r.body as { text?: unknown }).text ?? '');
        const shown = maskPrivate(text, r.role === 'user' && secretAsked);
        secretAsked = r.role !== 'user' && asksSecret(text);
        return `<tr><td>${r.at.toISOString()}</td><td>${r.role === 'user' ? '사용자' : '피클'}</td><td>${escape(shown)}</td></tr>`;
      });
      return page(reply, 200, `${FORM}<table>${lines.join('')}</table>`);
    });
  });
}
