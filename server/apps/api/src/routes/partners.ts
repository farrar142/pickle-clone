// 파트너 서비스 목록과 업체의 등록 신청(명세 21 §16.11). 승인 전의 신청은 관리자 말고는 누구에게도 보이지 않는다.
// 신청 화면은 관리자가 설정된 서버에만 있다. 승인은 관리자 화면의 「승인」 칸이 한다(명세 24).
import { count, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { partnerApplications } from '@pickle/db';
import { loadPartners } from '@pickle/core/partners/services.js';
import { isPartnerKind, type PartnerKind, type PartnersResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { AuthLimits, clientKey, MINUTE } from '../password/limits.js';
import { applyPage } from './partnerPage.js';
import { formParser } from '../html.js';

const PENDING_MAX = 500;
const LIMITS = { name: 40, url: 300, description: 500, contact: 100 };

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

  if (!ctx.config.admins) return;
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
  });
}

