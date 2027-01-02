// 관리자 로그인의 2단계(명세 24): 인증 앱·문자·복구 코드. 코드를 맞춰 보는 셈은 앱의 2단계(`mfa/routes.ts`)와 함께 쓴다.
// 화면의 말은 앱의 2단계 화면과 같다. 다른 기기의 승인은 받지 않는다.
import { and, count, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { mfaBackupCodes } from '@pickle/db';
import type { AppContext } from '../app.js';
import { html, type HtmlValue } from '../html.js';
import { ApiError } from '../http.js';
import { factorsOf } from '../mfa/gate.js';
import { mfaParts } from '../mfa/routes.js';
import { text, UUID_RE } from '../password/request.js';
import { failure, sendDocument, toLogin } from './page.js';
import { browserOf, keepNotice, keepSession, mayAdminister, newAdminSession, takeNotice, type AdminEntry } from './session.js';

type Step = 'totp' | 'sms' | 'backup';

type Challenge = Extract<AdminEntry, { mfa: unknown }>['mfa'];

const pageOf = (flowId: string, step: Step) => `/admin/mfa?flow=${flowId}&use=${step}`;

/** 이 계정이 지금 쓸 수 있는 방법과 처음 보일 방법. */
async function methodsOf(ctx: AppContext, smsOn: boolean, userId: string) {
  const factors = await factorsOf(ctx.db, userId);
  const [left] = await ctx.db.select({ n: count() }).from(mfaBackupCodes).where(and(eq(mfaBackupCodes.userId, userId), isNull(mfaBackupCodes.usedAt)));
  const usable: Record<Step, boolean> = { totp: factors.totp, sms: factors.sms && smsOn, backup: left!.n > 0 };
  const first = ([factors.defaultMethod, 'totp', 'sms', 'backup'] as const).find((step) => step && usable[step]) ?? null;
  return { usable, first, smsOff: factors.sms && !smsOn };
}

/** 로그인 수단을 통과한 뒤: 세션이 있으면 첫 칸으로, 2단계가 남았으면 그 화면으로. */
export async function enterAdmin(ctx: AppContext, req: FastifyRequest, reply: FastifyReply, entry: AdminEntry): Promise<FastifyReply> {
  if ('session' in entry) {
    keepSession(reply, entry.session);
    return reply.redirect('/admin/reports', 303);
  }
  const flow = entry.mfa;
  const parts = mfaParts(ctx, ctx.smsSender);
  // 기본 방식이 문자면 앱처럼 바로 보낸다.
  if ((await methodsOf(ctx, parts.smsOn, flow.userId)).first !== 'sms') return reply.redirect(`/admin/mfa?flow=${flow.id}`, 303);
  return sendAndShow(parts, req, reply, flow);
}

/** 문자를 보내고 문자 칸으로 간다. 보내지 못했으면 그 까닭을 한 번 보인다. */
async function sendAndShow(parts: ReturnType<typeof mfaParts>, req: FastifyRequest, reply: FastifyReply, flow: Challenge): Promise<FastifyReply> {
  try {
    await parts.sendCode(flow, req.ip);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    keepNotice(reply, e.message);
    return reply.redirect(pageOf(flow.id, 'sms'), 303);
  }
  return reply.redirect(`${pageOf(flow.id, 'sms')}&sent=1`, 303);
}

/** `scope` 는 `/admin` 아래이고 폼 본문과 같은 출처 검사가 걸려 있다. */
export function registerAdminMfa(scope: FastifyInstance, ctx: AppContext): void {
  const parts = mfaParts(ctx, ctx.smsSender);
  const formOf = (req: FastifyRequest) => (req.body ?? {}) as Record<string, string>;

  /** 이 브라우저가 시작한 살아 있는 진행. */
  const flowOf = async (req: FastifyRequest, flowId: string): Promise<Challenge | null> => {
    const browser = browserOf(req);
    if (!browser || !UUID_RE.test(flowId)) return null;
    return parts.find(flowId, browser, true).catch((e: unknown) => {
      if (e instanceof ApiError) return null;
      throw e;
    });
  };

  async function page(reply: FastifyReply, status: number, flow: Challenge, o: { use?: string; sent: boolean; error: string | null }): Promise<FastifyReply> {
    const { usable, first, smsOff } = await methodsOf(ctx, parts.smsOn, flow.userId);
    const step = (['totp', 'sms', 'backup'] as const).find((s) => s === o.use && usable[s]) ?? first;
    const hidden = html`<input type="hidden" name="flow" value="${flow.id}">`;
    const error = o.error ? failure(o.error) : '';
    const codeForm = (inner: HtmlValue) => html`<form class="card" method="post" action="/admin/login/mfa">${hidden}<input type="hidden" name="use" value="${step ?? ''}">${error}${inner}<button class="b p wide">확인</button></form>`;
    const send = (label: string) => html`<form method="post" action="/admin/login/mfa/sms">${hidden}<button class="b wide">${label}</button></form>`;
    const number = html`<label class="field">6자리 번호 <input class="in" name="code" maxlength="40" inputmode="numeric" autocomplete="one-time-code" required></label>`;

    let body;
    if (step === 'totp') body = codeForm(html`<p>인증 앱에 보이는 6자리 번호를 넣어 주세요.</p>${number}`);
    else if (step === 'backup') body = codeForm(html`<label class="field">복구 코드 <input class="in" name="backupCode" maxlength="40" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>`);
    else if (step === 'sms') {
      body = flow.smsSentAt
        ? html`${codeForm(html`${o.sent ? html`<p>인증한 전화번호로 번호를 보냈어요.</p>` : ''}${number}`)}${send('다시 보내기')}`
        : html`${error}${send('문자로 번호 받기')}`;
    } else body = error;

    const other = (to: 'totp' | 'backup', label: string) =>
      step !== to && usable[to] ? html`<form method="get" action="/admin/mfa">${hidden}<input type="hidden" name="use" value="${to}"><button class="b wide">${label}</button></form>` : '';
    // 앱처럼 문자를 고르면 바로 보낸다.
    const otherSms = step !== 'sms' && usable.sms ? send('문자로 번호 받기') : '';
    return sendDocument(
      reply,
      status,
      '로그인 · 피클 관리자',
      html`<main class="narrow"><h1>${step === 'backup' ? '복구 코드로 로그인' : '2단계 인증'}</h1>${smsOff ? failure('문자 발송이 꺼져 있어요') : ''}${body}${other('totp', '인증 앱 번호 넣기')}${otherSms}${other('backup', '복구 코드 쓰기')}<p><a href="/admin">뒤로</a></p></main>`,
    );
  }

  scope.get('/mfa', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const flow = await flowOf(req, q.flow ?? '');
    if (!flow) return toLogin(reply, 'failed');
    return page(reply, 200, flow, { use: q.use, sent: q.sent === '1', error: takeNotice(req, reply) });
  });

  scope.post('/login/mfa/sms', async (req, reply) => {
    const flow = await flowOf(req, formOf(req).flow ?? '');
    if (!flow) return toLogin(reply, 'failed');
    // 들어갈 수 없게 된 계정에는 코드를 보내지 않는다.
    if (!(await mayAdminister(ctx.db, ctx, flow.userId))) return toLogin(reply, 'denied');
    return sendAndShow(parts, req, reply, flow);
  });

  scope.post('/login/mfa', async (req, reply) => {
    const b = formOf(req);
    const backup = b.backupCode !== undefined;
    const browser = browserOf(req);
    const flowId = b.flow ?? '';
    if (!browser || !UUID_RE.test(flowId)) return toLogin(reply, 'failed');
    try {
      const code = text(b, backup ? 'backupCode' : 'code', 40);
      const flow = await parts.attempt(req, flowId, browser, true);
      const token = await ctx.db.transaction(async (tx) => {
        await parts.claim(tx, flow);
        // 코드를 넣는 사이에 빠지거나 정지된 계정은 들어오지 않고, 코드도 쓰지 않는다.
        if (!(await mayAdminister(tx, ctx, flow.userId))) return null;
        await parts.prove(tx, flow, code, backup);
        return newAdminSession(tx, ctx, flow.userId);
      });
      if (!token) return toLogin(reply, 'denied');
      keepSession(reply, token);
      return reply.redirect('/admin/reports', 303);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 429) void reply.headers(e.headers);
      // 시간이 지났거나 다 쓴 진행은 처음부터 다시 한다.
      const flow = e.code === 'mfa_expired' ? null : await flowOf(req, flowId);
      if (!flow) return toLogin(reply, 'failed');
      return page(reply, e.status, flow, { use: backup ? 'backup' : b.use, sent: false, error: e.message });
    }
  });
}
