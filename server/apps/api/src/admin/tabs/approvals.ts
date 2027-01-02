// 승인 칸(명세 24): 가입 대기, 후기 링크, 파트너 업체.
import { asc, count, eq, isNull, min } from 'drizzle-orm';
import { partnerApplications, reviewSubmissions, signupWaitlist } from '@pickle/db';
import { decideReview, pendingReviews, SMS_SENDERS, usageSettings } from '@pickle/events';
import { isPartnerKind } from '@pickle/protocol';
import type { AppContext } from '../../app.js';
import { html, type Html } from '../../html.js';
import { ApiError } from '../../http.js';
import { WORDS } from '../../routes/partnerPage.js';
import { admitWaitlist } from '../../waitlist.js';
import { moreList, PAGE_SIZE, shownOf } from '../list.js';
import { decidePartner } from '../partners.js';
import type { AdminCall, AdminReply, AdminTab } from '../tab.js';
import { monthDay } from '../when.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIT_MAX = 100;
const LISTS = ['reviews', 'partners', 'approved'] as const;
type List = (typeof LISTS)[number];

/** 문자를 켠 서버의 발송 설정. `waitlist` 명령이 보는 값과 같다. */
const smsOf = ({ config, smsSender }: AppContext) =>
  config.sms && config.phonebookKey ? { send: smsSender ?? SMS_SENDERS[config.sms.provider], secret: config.phonebookKey, publicBaseUrl: config.publicBaseUrl } : null;

/** 사용량 한도를 끈 서버는 후기가 없다. */
const reviewsOn = async ({ db }: AppContext): Promise<boolean> => (await usageSettings(db)).dailyUnits > 0;

const waitingOf = async ({ db }: AppContext) =>
  (await db.select({ n: count(), first: min(signupWaitlist.createdAt) }).from(signupWaitlist).where(isNull(signupWaitlist.invitedAt)))[0]!;

const reviewCount = async ({ db }: AppContext): Promise<number> => (await db.select({ n: count() }).from(reviewSubmissions).where(eq(reviewSubmissions.status, 'pending')))[0]!.n;

const partnerCount = async ({ db }: AppContext, status: 'pending' | 'approved'): Promise<number> =>
  (await db.select({ n: count() }).from(partnerApplications).where(eq(partnerApplications.status, status)))[0]!.n;

/** 목록마다 지금까지 본 수를 주소에 둔다. */
function keep(query: AdminCall['query'], over: Partial<Record<List, number>> = {}): string {
  const params = new URLSearchParams();
  for (const list of LISTS) {
    const show = over[list] ?? shownOf({ show: query[list] });
    if (show > PAGE_SIZE) params.set(list, String(show));
  }
  return params.size ? `?${params}` : '';
}

function listOf<T>(call: AdminCall, list: List, rows: T[], item: (row: T) => Html): Html {
  return moreList({ rows, show: shownOf({ show: call.query[list] }), item, anchor: `more-${list}`, href: (n) => `/admin/approvals${keep(call.query, { [list]: n })}` });
}

const limitOf = (call: AdminCall, list: List): number => shownOf({ show: call.query[list] }) + 1;

/** 후기 링크는 사용자가 적은 글이라 http·https 만 연다. */
const webLink = (url: string): Html => {
  const protocol = URL.parse(url)?.protocol;
  return protocol === 'http:' || protocol === 'https:'
    ? html`<a class="s one" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`
    : html`<div class="s one">${url}</div>`;
};

async function waitlistPart(ctx: AppContext, call: AdminCall, error: string | undefined): Promise<Html> {
  const { n, first } = await waitingOf(ctx);
  const action = !smsOf(ctx)
    ? html`<p class="s">문자 발송이 꺼져 있어요</p>`
    : n === 0
      ? ''
      : html`<form method="post" action="/admin/approvals/waitlist${keep(call.query)}" class="admit"><input class="in" type="number" name="count" value="10" min="1" max="${ADMIT_MAX}" required aria-label="인원"${
          error ? html` aria-invalid="true" aria-describedby="admit-error" autofocus` : ''
        }><button class="b p">승인</button></form>`;
  return html`<h2>가입 대기 <span class="s">${n}명</span></h2>${error ? html`<p class="error" role="alert" id="admit-error">${error}</p>` : ''}<div class="card item"><div>${
    first ? html`가장 먼저 신청한 사람부터 <span class="s">· 첫 신청 ${monthDay(first)}</span>` : html`<span class="s">아직 없어요</span>`
  }</div>${action}</div>`;
}

async function reviewPart(ctx: AppContext, call: AdminCall): Promise<Html | ''> {
  if (!(await reviewsOn(ctx))) return '';
  const [n, rows] = await Promise.all([reviewCount(ctx), pendingReviews(ctx.db).limit(limitOf(call, 'reviews'))]);
  return html`<h3>후기 링크 <span class="s">${n}건</span></h3>${listOf(
    call,
    'reviews',
    rows,
    (r) =>
      html`<div class="item"><div><b>${r.name || '이름 없음'}</b>${webLink(r.url)}</div><form method="post" action="/admin/approvals/reviews/${r.id}${keep(call.query)}"><button class="b" name="decision" value="reject">거절</button><button class="b p" name="decision" value="approve">승인하고 티켓 주기</button></form></div>`,
  )}`;
}

async function partnerPart(ctx: AppContext, call: AdminCall, status: 'pending' | 'approved'): Promise<Html> {
  const list = status === 'pending' ? 'partners' : 'approved';
  const order = status === 'pending' ? [asc(partnerApplications.createdAt), asc(partnerApplications.id)] : [asc(partnerApplications.name), asc(partnerApplications.id)];
  const [n, rows] = await Promise.all([
    partnerCount(ctx, status),
    ctx.db.select().from(partnerApplications).where(eq(partnerApplications.status, status)).orderBy(...order).limit(limitOf(call, list)),
  ]);
  const buttons =
    status === 'pending'
      ? html`<button class="b" name="decision" value="reject">거절</button><button class="b p" name="decision" value="approve">승인</button>`
      : html`<button class="b d" name="decision" value="remove">내리기</button>`;
  return html`<h3>${status === 'pending' ? '파트너 업체' : '승인한 업체'} <span class="s">${n}건</span></h3>${listOf(
    call,
    list,
    rows,
    (p) =>
      html`<div class="item"><div><b>${p.name}</b> <span class="chip">${isPartnerKind(p.kind) ? WORDS.ko.kinds[p.kind] : p.kind}</span><div class="s">${p.description}</div><div class="s">${
        p.method === 'mcp' ? WORDS.ko.mcp : WORDS.ko.browser
      } · ${p.url}</div><div class="s">연락처 ${p.contact}</div></div><form method="post" action="/admin/approvals/partners/${p.id}${keep(call.query)}">${buttons}</form></div>`,
  )}`;
}

async function page(ctx: AppContext, call: AdminCall, error?: string): Promise<AdminReply> {
  const parts = await Promise.all([waitlistPart(ctx, call, error), reviewPart(ctx, call), partnerPart(ctx, call, 'pending'), partnerPart(ctx, call, 'approved')]);
  return { body: html`<div class="approvals">${parts}</div>`, ...(error ? { status: 400 } : {}) };
}

/** 주소의 id 와 누른 단추. */
function decisionOf<T extends string>(call: AdminCall, allowed: readonly T[]): { id: string; decision: T } {
  const id = call.params.id ?? '';
  const decision = allowed.find((d) => d === call.form.decision);
  if (!UUID.test(id) || !decision) throw new ApiError(400, 'bad_request', '요청이 올바르지 않아요');
  return { id, decision };
}

export const approvalsTab: AdminTab = {
  id: 'approvals',
  label: '승인',
  // 화면에서 처리할 수 있는 것만 센다.
  count: async (ctx) => {
    const [waiting, reviews, partners] = await Promise.all([
      smsOf(ctx) ? waitingOf(ctx).then((w) => w.n) : 0,
      reviewsOn(ctx).then((on) => (on ? reviewCount(ctx) : 0)),
      partnerCount(ctx, 'pending'),
    ]);
    return waiting + reviews + partners;
  },
  routes: (routes, ctx) => {
    const back = (call: AdminCall, notice: string): AdminReply => ({ redirect: `/admin/approvals${keep(call.query)}`, notice });

    routes.get('', (call) => page(ctx, call));

    routes.post('waitlist', async (call) => {
      const sms = smsOf(ctx);
      if (!sms) throw new ApiError(404, 'sms_disabled', '문자 발송이 꺼져 있어요');
      const raw = call.form.count ?? '';
      const n = /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
      if (n < 1 || n > ADMIT_MAX) return page(ctx, call, `인원은 1부터 ${ADMIT_MAX}까지 적어 주세요`);
      const done = await admitWaitlist({ db: ctx.db, ...sms, count: n, now: new Date(ctx.now()) });
      return back(call, done ? `${done.sent}명에게 보냈어요 · 보내지 못한 사람 ${done.failed}명` : '보내는 중이에요');
    });

    routes.post('reviews/:id', async (call) => {
      if (!(await reviewsOn(ctx))) throw new ApiError(404, 'usage_disabled', '사용량 한도를 끈 서버예요');
      const { id, decision } = decisionOf(call, ['approve', 'reject']);
      const done = await decideReview(ctx.db, ctx.redis, id, decision === 'approve', new Date(ctx.now()));
      if (!done) return back(call, '이미 결정한 후기예요');
      return back(call, decision === 'approve' ? '승인하고 티켓을 줬어요' : '거절했어요');
    });

    routes.post('partners/:id', async (call) => {
      const { id, decision } = decisionOf(call, ['approve', 'reject', 'remove']);
      const done = await decidePartner(ctx.db, { id, from: decision === 'remove' ? 'approved' : 'pending', approve: decision === 'approve', by: call.admin.id, at: new Date(ctx.now()) });
      if (!done) return back(call, '다른 관리자가 이미 결정했어요');
      return back(call, { approve: '승인했어요', reject: '거절했어요', remove: '목록에서 내렸어요' }[decision]);
    });
  },
  css: `
.approvals .item{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.approvals .item>div{flex:1 1 200px;min-width:0}
.approvals .item form{display:flex;gap:8px;flex-wrap:wrap}
.approvals a.one{display:block}
.approvals .admit .in{width:80px}
.approvals .item p{margin:0}
.approvals h2+.error{margin-top:0}
`,
};
