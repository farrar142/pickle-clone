// 직원의 내용 열람(명세 21 §16.24). 직원이 설정된 서버에만 길이 있다.
// 열람 기록을 남긴 뒤에만 내용을 보이고, 비밀번호·카드 번호·인증번호는 가린다.
import { createHash, timingSafeEqual } from 'node:crypto';
import { desc, eq, inArray, and } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { messages, pickles, staffAccessLogs, users } from '@pickle/db';
import { maskCardNumbers } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { AuthLimits, clientKey, MINUTE } from '../password/limits.js';
import { maskSecrets } from '../searchText.js';

const SHOWN = 200;
const REASON_MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 비밀번호·인증번호를 말하는 글. 짧은 숫자도 가리고, 피클이 물은 바로 다음 답은 통째로 가린다. */
const SECRET_TALK = /비밀\s*번호|암호|인증|코드|passw|passcode|\bPIN\b|\bOTP\b|code|パスワード|暗証|認証/i;

export function maskForStaff(text: string, asked: boolean): string {
  if (asked) return '••••';
  const masked = maskSecrets(maskCardNumbers(text))
    .replace(/((?:passw(?:or)?d|passcode|PIN|パスワード|暗証番号)\s*(?:is|は|[:=：])?\s*)[!-~]*[0-9A-Za-z][!-~]*/gi, '$1••••');
  return SECRET_TALK.test(text) ? masked.replace(/\d(?:[- ]?\d){3,}/g, '••••') : masked;
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (reply: FastifyReply, status: number, body: string) =>
  reply
    .code(status)
    .headers({ 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'", 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff' })
    .type('text/html; charset=utf-8')
    .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>열람</title>${body}`);

const FORM = `<form method="post" action="/staff/view"><p><label>피클 ID <input name="user" required></label></p><p><label>까닭 <input name="reason" required maxlength="${REASON_MAX}"></label></p><button>열람</button></form>`;

export function registerStaffRoutes(app: FastifyInstance, ctx: AppContext): void {
  const staff = ctx.config.staff;
  if (!staff) return;
  const { db, redis, now } = ctx;
  const limits = new AuthLimits(redis, now);

  /** Basic 인증의 이름과 키. 틀린 시도는 주소마다 세어 막는다. */
  async function staffOf(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    const raw = /^Basic ([A-Za-z0-9+/=]+)$/.exec(req.headers.authorization ?? '')?.[1];
    const pair = raw ? Buffer.from(raw, 'base64').toString('utf8') : '';
    const at = pair.indexOf(':');
    const name = pair.slice(0, Math.max(at, 0));
    const want = staff!.get(name);
    if (want && timingSafeEqual(createHash('sha256').update(pair.slice(at + 1)).digest(), Buffer.from(want, 'hex'))) return name;
    if (raw) await limits.check('staff-ip', clientKey(req.ip), 10, 10 * MINUTE);
    void reply.header('www-authenticate', 'Basic realm="staff", charset="UTF-8"');
    await page(reply, 401, '<p>직원 인증이 필요해요</p>');
    return null;
  }

  void app.register(async (scope) => {
    scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 4096 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));

    scope.get('/staff', async (req, reply) => ((await staffOf(req, reply)) ? page(reply, 200, FORM) : reply));

    scope.post('/staff/view', async (req, reply) => {
      const name = await staffOf(req, reply);
      if (!name) return reply;
      // 브라우저가 저장한 인증으로 남의 페이지가 대신 여는 것을 막는다.
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') return page(reply, 403, '<p>이 화면에서만 열 수 있어요</p>');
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
        .where(and(eq(messages.userId, found.id), eq(messages.kind, 'text')))
        .orderBy(desc(messages.seq))
        .limit(SHOWN);
      let secretAsked = false;
      const lines = rows.reverse().map((r) => {
        const text = String((r.body as { text?: unknown }).text ?? '');
        const shown = maskForStaff(text, r.role === 'user' && secretAsked);
        secretAsked = r.role !== 'user' && SECRET_TALK.test(text);
        return `<tr><td>${r.at.toISOString()}</td><td>${r.role === 'user' ? '사용자' : '피클'}</td><td>${escape(shown)}</td></tr>`;
      });
      return page(reply, 200, `${FORM}<table>${lines.join('')}</table>`);
    });
  });
}
