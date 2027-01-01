// 파트너 서비스 목록과 업체의 등록 신청(명세 21 §16.11). 승인 전의 신청은 직원 말고는 누구에게도 보이지 않는다.
// 신청 화면과 직원의 승인 길은 직원이 설정된 서버에만 있다.
import { count, desc, eq, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { partnerApplications } from '@pickle/db';
import { loadPartners } from '@pickle/core/partners/services.js';
import { isPartnerKind, type PartnerKind, type PartnersResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { AuthLimits, clientKey, MINUTE } from '../password/limits.js';
import { applyPage } from './partnerPage.js';
import { crossSite, escape, formParser, page, staffGate } from './staff.js';

const PENDING_MAX = 500;
const LIMITS = { name: 40, url: 300, description: 500, contact: 100 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const httpsUrl = (text: string): boolean => {
  const url = URL.parse(text);
  return !!url && url.protocol === 'https:' && !url.username && !url.password;
};

export function registerPartnerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const services = loadPartners(process.env);

  app.get('/v1/partners', { preHandler: requireAuth(ctx) }, async (): Promise<PartnersResponse> => {
    const approved = await db.select().from(partnerApplications).where(eq(partnerApplications.status, 'approved')).orderBy(partnerApplications.name);
    return {
      partners: [
        ...services.map((s) => ({ id: s.kind, name: s.name, kind: s.kind, method: 'adapter' as const, url: null, description: null })),
        ...approved.map((a) => ({ id: a.id, name: a.name, kind: a.kind as PartnerKind, method: a.method, url: a.url, description: a.description })),
      ],
    };
  });

  if (!ctx.config.staff) return;
  const staffOf = staffGate(ctx);
  const limits = new AuthLimits(redis, now);

  void app.register(async (scope) => {
    formParser(scope);

    scope.get<{ Querystring: { lang?: string } }>('/partners/apply', async (req, reply) => applyPage(reply, 200, req.query.lang ?? req.headers['accept-language']));

    scope.post<{ Querystring: { lang?: string } }>('/partners/apply', async (req, reply) => {
      const lang = req.query.lang ?? req.headers['accept-language'];
      await limits.check('partner-apply', clientKey(req.ip), 5, 60 * MINUTE);
      const b = (req.body ?? {}) as Record<string, string | undefined>;
      const field = (key: keyof typeof LIMITS) => (b[key] ?? '').trim();
      const values = { name: field('name'), url: field('url'), description: field('description'), contact: field('contact') };
      const { kind, method } = b;
      const filled = (Object.keys(LIMITS) as (keyof typeof LIMITS)[]).every((k) => values[k] && values[k].length <= LIMITS[k]);
      if (!filled || !isPartnerKind(kind) || (method !== 'browser' && method !== 'mcp') || !httpsUrl(values.url)) return applyPage(reply, 400, lang, 'invalid');
      const [pending] = await db.select({ n: count() }).from(partnerApplications).where(eq(partnerApplications.status, 'pending'));
      if (pending!.n >= PENDING_MAX) return applyPage(reply, 503, lang, 'full');
      await db.insert(partnerApplications).values({ ...values, kind, method, createdAt: new Date(now()) });
      return applyPage(reply, 200, lang, 'done');
    });

    scope.get('/staff/partners', async (req, reply) => {
      if (!(await staffOf(req, reply))) return reply;
      const rows = await db.select().from(partnerApplications).where(ne(partnerApplications.status, 'rejected')).orderBy(desc(partnerApplications.createdAt));
      const button = (id: string, decision: string, label: string) => `<form method="post" action="/staff/partners/decide"><input type="hidden" name="id" value="${id}"><button name="decision" value="${decision}">${label}</button></form>`;
      const lines = rows.map(
        (r) =>
          `<tr>${[r.status === 'pending' ? '대기' : '승인', r.name, r.kind, r.method, r.url, r.description, r.contact].map((v) => `<td>${escape(v)}</td>`).join('')}<td>${r.status === 'pending' ? button(r.id, 'approve', '승인') : ''}${button(r.id, 'reject', r.status === 'pending' ? '거절' : '내리기')}</td></tr>`,
      );
      return page(reply, 200, `<h1>파트너 등록 신청</h1><table>${lines.join('')}</table>`);
    });

    scope.post('/staff/partners/decide', async (req, reply) => {
      const name = await staffOf(req, reply);
      if (!name) return reply;
      if (crossSite(req)) return page(reply, 403, '<p>이 화면에서만 할 수 있어요</p>');
      const b = (req.body ?? {}) as Record<string, string | undefined>;
      if (!UUID.test(b.id ?? '') || (b.decision !== 'approve' && b.decision !== 'reject')) return page(reply, 400, '<p>요청이 올바르지 않아요</p>');
      const done = await db
        .update(partnerApplications)
        .set({ status: b.decision === 'approve' ? 'approved' : 'rejected', decidedBy: name, decidedAt: new Date(now()) })
        .where(eq(partnerApplications.id, b.id!))
        .returning({ id: partnerApplications.id });
      return done.length ? reply.redirect('/staff/partners', 303) : page(reply, 404, '<p>없는 신청이에요</p>');
    });
  });
}

