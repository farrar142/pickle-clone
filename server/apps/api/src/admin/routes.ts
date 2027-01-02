// `/admin` 아래의 모든 길(명세 24). `ADMIN_USERS` 가 없으면 만들지 않아 404 다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import { formParser, html } from '../html.js';
import { ApiError } from '../http.js';
import { registerAdminLogin } from './login.js';
import { CSP, sendDocument, shell } from './page.js';
import { adminOf, keepNotice, takeNotice } from './session.js';
import { BASE_CSS } from './style.js';
import type { AdminCall, AdminReply, AdminTab, TabRoutes } from './tab.js';
import { approvalsTab } from './tabs/approvals.js';
import { limitsTab } from './tabs/limits.js';
import { phoneTab } from './tabs/phone.js';
import { reportsTab } from './tabs/reports.js';
import { usersTab } from './tabs/users.js';

const TABS: readonly AdminTab[] = [reportsTab, usersTab, approvalsTab, phoneTab, limitsTab];

/** 바꾸는 요청이 이 화면에서 왔는가. 어디서 왔는지 알 수 없으면 아니다. */
function sameOrigin(req: FastifyRequest, publicBaseUrl: string): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin';
  const origin = URL.parse(req.headers.origin ?? '');
  return !!origin && (origin.origin === new URL(publicBaseUrl).origin || origin.host === req.host);
}

const message = (reply: FastifyReply, status: number, text: string) =>
  sendDocument(reply, status, '피클 관리자', html`<main class="narrow"><p>${text}</p><p><a href="/admin">뒤로</a></p></main>`);

const strings = (body: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries((body ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext, all: readonly AdminTab[] = TABS): void {
  if (!ctx.config.admins) return;
  const css = [BASE_CSS, ...all.map((t) => t.css ?? '')].join('');

  void app.register(
    async (scope) => {
      formParser(scope, 16 * 1024);

      scope.addHook('onRequest', async (req, reply) => {
        if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req, ctx.config.publicBaseUrl)) return message(reply, 403, '이 화면에서만 할 수 있어요');
      });
      scope.addHook('preHandler', async (req) => {
        req.body = strings(req.body);
      });
      scope.addHook('onSend', async (_req, reply, payload) => {
        void reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').header('referrer-policy', 'same-origin');
        if (!reply.hasHeader('content-security-policy')) void reply.header('content-security-policy', CSP);
        return payload;
      });
      scope.setNotFoundHandler((_req, reply) => message(reply, 404, '없는 화면이에요'));
      // DB 오류 객체에는 넣은 값이 실리므로 코드만 남긴다.
      scope.setErrorHandler((e: { statusCode?: number; code?: string; cause?: { code?: string } }, _req, reply) => {
        if (e instanceof ApiError) return message(reply, e.status, e.message);
        if (e.statusCode && e.statusCode < 500) return message(reply, e.statusCode, '요청이 올바르지 않아요');
        console.error(JSON.stringify({ event: 'admin_error', code: e.cause?.code ?? e.code ?? null }));
        return message(reply, 500, '문제가 생겼어요. 다시 해 주세요');
      });

      scope.get('/admin.css', async (_req, reply) => reply.type('text/css; charset=utf-8').send(css));
      registerAdminLogin(scope, ctx);
      for (const tab of all) tab.routes(tabRoutes(scope, ctx, tab, all), ctx);
    },
    { prefix: '/admin' },
  );
}

function tabRoutes(scope: FastifyInstance, ctx: AppContext, tab: AdminTab, all: readonly AdminTab[]): TabRoutes {
  const url = (path: string) => (path ? `/${tab.id}/${path}` : `/${tab.id}`);

  const callOf = async (req: FastifyRequest): Promise<AdminCall | null> => {
    const admin = await adminOf(ctx, req);
    return admin && { req, admin, params: req.params as AdminCall['params'], query: req.query as AdminCall['query'], form: req.method === 'GET' ? {} : strings(req.body) };
  };

  const page = (handle: (call: AdminCall) => Promise<AdminReply>) => async (req: FastifyRequest, reply: FastifyReply) => {
    const call = await callOf(req);
    if (!call) return reply.redirect('/admin', 303);
    const out = await handle(call);
    if ('redirect' in out) {
      if (out.notice) keepNotice(reply, out.notice);
      return reply.redirect(out.redirect, 303);
    }
    const tabs = await Promise.all(all.map(async (t) => ({ tab: t, count: (await t.count?.(ctx)) ?? 0 })));
    return sendDocument(reply, out.status ?? 200, `${tab.label} · 피클 관리자`, shell({ admin: call.admin, tabs, current: tab.id, notice: takeNotice(req, reply), body: out.body }));
  };

  return {
    get: (path, view) => void scope.get(url(path), page(view)),
    post: (path, act) => void scope.post(url(path), page(act)),
    file: (path, send) =>
      void scope.get(url(path), async (req, reply) => {
        const call = await callOf(req);
        return call ? send(call, reply) : reply.redirect('/admin', 303);
      }),
  };
}
