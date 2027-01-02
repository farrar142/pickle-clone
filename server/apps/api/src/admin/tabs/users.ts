// 사용자 칸(명세 24): 찾기와 목록, 한 사람의 사용량·티켓·대화 열람·정지.
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, ilike, isNull, max, or, sql, type SQL } from 'drizzle-orm';
import { devices, pickles, sessions, usageWindows, users, type DbExecutor } from '@pickle/db';
import { grantAdminTickets, percentOf, reachedPeriods, readUsage, readWindow, releaseAccount, resetUsage, suspendAccount, usageSettings } from '@pickle/events';
import { PERIOD_WORDS, type TicketKind, type UsageSettings } from '@pickle/protocol';
import type { AppContext } from '../../app.js';
import { html, type Html } from '../../html.js';
import { ApiError } from '../../http.js';
import { recordAdminAction } from '../actions.js';
import { moreList, PAGE_SIZE, shownOf } from '../list.js';
import { notice } from '../page.js';
import type { AdminCall, AdminReply, AdminTab } from '../tab.js';
import { openTranscript, REASON_MAX, type Bubble } from '../transcript.js';
import { clock, dayLabel, fullDate, monthDay } from '../when.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TICKETS_MAX = 100;
const KINDS: Record<TicketKind, string> = { full: '전체 티켓', half: '절반 티켓' };

/** 지우지 않은 사람들, 마지막으로 쓴 순. 마지막 사용은 기기 접속과 세션 갱신 가운데 늦은 때다. */
function people(ctx: AppContext, where?: SQL) {
  const seen = ctx.db.select({ userId: devices.userId, at: max(devices.lastSeenAt).as('seen_at') }).from(devices).groupBy(devices.userId).as('seen');
  const renewed = ctx.db.select({ userId: sessions.userId, at: max(sessions.rotatedAt).as('renewed_at') }).from(sessions).groupBy(sessions.userId).as('renewed');
  const lastUsed = sql`greatest(${seen.at}, ${renewed.at})`;
  return ctx.db
    .select({
      id: users.id,
      name: users.name,
      pickleId: pickles.contactId,
      step: users.onboardingStep,
      createdAt: users.createdAt,
      suspendedAt: users.suspendedAt,
      suspensionReason: users.suspensionReason,
      /** 지금 창의 셈. 창이 없거나 지났으면 null. */
      used: usageWindows.used,
      lastUsed: lastUsed.mapWith((v: string) => new Date(v)).as('last_used'),
    })
    .from(users)
    .leftJoin(pickles, eq(pickles.userId, users.id))
    .leftJoin(usageWindows, and(eq(usageWindows.userId, users.id), gt(usageWindows.resetAt, new Date(ctx.now()))))
    .leftJoin(seen, eq(seen.userId, users.id))
    .leftJoin(renewed, eq(renewed.userId, users.id))
    .where(and(isNull(users.deletedAt), isNull(users.deletingAt), where))
    .orderBy(sql`${lastUsed} DESC NULLS LAST`, desc(users.createdAt), users.id);
}

type Person = Awaited<ReturnType<typeof people>>[number];

const contains = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** 이름이나 피클 ID 의 일부. 피클 ID 는 앱에 치는 것처럼 빈칸·`-` 를 빼고 본다. */
function matching(q: string): SQL | undefined {
  if (!q) return undefined;
  const id = q.replace(/[\s-]/g, '');
  return or(ilike(users.name, contains(q)), id ? ilike(pickles.contactId, contains(id)) : undefined);
}

const searched = (query: AdminCall['query']): string => (query.q ?? '').trim().slice(0, 100);

/** 목록의 상태(찾는 말, 더 본 수)를 잇는 주소의 꼬리. */
function keep(q: string, show: number): string {
  const params = new URLSearchParams({ ...(q ? { q } : {}), ...(show > PAGE_SIZE ? { show: String(show) } : {}) }).toString();
  return params ? `?${params}` : '';
}

const chips = (p: Person): Html => html`${p.suspendedAt ? html` <span class="chip r">정지</span>` : ''}${p.step === 'done' ? '' : html` <span class="chip a">가입 중</span>`}`;
const nameOf = (p: Person): string => p.name || '이름 없음';
const lastUsedText = (p: Person, now: Date): string => (p.lastUsed ? dayLabel(p.lastUsed, now) : '—');

async function listColumn(ctx: AppContext, call: AdminCall, selected?: string): Promise<Html> {
  const q = searched(call.query);
  const show = shownOf(call.query);
  const now = new Date(ctx.now());
  const settings = await usageSettings(ctx.db);
  const rows = await people(ctx, matching(q)).limit(show + 1);
  const base = selected ? `/admin/users/${selected}` : '/admin/users';
  // 찾은 수는 화면 낭독기가 읽는다.
  const found = q && !selected ? html`<p class="s" role="status" tabindex="-1" autofocus>${rows.length > show ? `${show}명 넘게` : `${rows.length}명`} 찾음</p>` : '';
  return html`<div><form method="get" action="/admin/users" role="search"><input class="in find" type="search" name="q" value="${q}" placeholder="이름·피클 ID 찾기" aria-label="이름·피클 ID 찾기"></form>${found}${moreList({
    rows,
    show,
    href: (n) => `${base}${keep(q, n)}`,
    item: (p) =>
      html`<a class="row" href="/admin/users/${p.id}${keep(q, show)}#user"${p.id === selected ? html` aria-current="true"` : ''}><div class="t"><span>${nameOf(p)}</span>${chips(p)}${
        settings.dailyUnits > 0 ? html`<span class="s">${percentOf(p.used ?? 0, settings)}%</span>` : ''
      }</div><div class="s">${p.pickleId ?? '피클 ID 없음'} · ${lastUsedText(p, now)}</div></a>`,
  })}</div>`;
}

interface Shown {
  /** 받지 못한 칸에 할 말. */
  errors?: { count?: string; reason?: string; suspend?: string };
  bubbles?: Bubble[];
}

const fieldError = (id: string, message: string | undefined): Html | '' => (message ? html`<p class="error" role="alert" id="${id}">${message}</p>` : '');
const invalid = (id: string, message: string | undefined): Html | '' => (message ? html` aria-invalid="true" aria-describedby="${id}" autofocus` : '');

const resetText = (at: Date): string => (clock(at) === '04:00' ? '새벽 4시에 초기화' : `${monthDay(at)} ${clock(at)}에 초기화`);

async function usageCard(ctx: AppContext, p: Person, settings: UsageSettings, query: string, error: string | undefined): Promise<Html> {
  const now = new Date(ctx.now());
  const [{ percent, tickets, halfTickets }, { resetAt }, reached] = await Promise.all([
    readUsage(ctx.db, p.id, now, settings),
    readWindow(ctx.db, p.id, now),
    reachedPeriods(ctx.db, p.id, now, settings),
  ]);
  const action = (path: string) => `/admin/users/${p.id}/${path}${query}`;
  return html`<div class="card"><h3 class="top">오늘 사용량</h3><div>${percent}% <span class="s">· ${resetText(resetAt)}</span></div><progress max="100" value="${percent}" aria-label="오늘 사용량"></progress>${reached.map(
    (r) => html`<p class="error">${PERIOD_WORDS[r.period]} 한도에 닿음 · ${monthDay(r.resetAt)} 초기화</p>`,
  )}<form method="post" action="${action('reset')}"><button class="b">바로 0으로 초기화</button></form><h3>초기화 티켓 <span class="s">전체 ${tickets}장 · 절반 ${halfTickets ?? 0}장</span></h3>${fieldError('count-error', error)}<form method="post" action="${action('tickets')}" class="acts top"><input type="hidden" name="key" value="${randomUUID()}"><select class="in" name="kind" aria-label="티켓 종류">${Object.entries(
    KINDS,
  ).map(([value, label]) => html`<option value="${value}">${label}</option>`)}</select><input class="in count" type="number" name="count" value="1" min="1" max="${TICKETS_MAX}" required aria-label="장수"${invalid('count-error', error)}><button class="b p">티켓 주기</button></form></div>`;
}

const transcriptCard = (p: Person, now: Date, query: string, shown: Shown): Html => html`<div class="card"><h3 class="top">대화 열람</h3>${fieldError('reason-error', shown.errors?.reason)}<form method="post" action="/admin/users/${p.id}/transcript${query}" class="acts top"><input class="in grow" name="reason" placeholder="까닭" aria-label="까닭" maxlength="${REASON_MAX}" required pattern=".*\\S.*"${invalid('reason-error', shown.errors?.reason)}><button class="b">열람</button></form>${
  shown.bubbles === undefined
    ? ''
    : html`${notice('대화를 열었어요')}${
        shown.bubbles.length === 0
          ? html`<p class="s">아직 없어요</p>`
          : html`<ol class="msgs">${shown.bubbles.map((b) => {
              const today = fullDate(b.at) === fullDate(now);
              return html`<li class="msg"><span class="s">${today ? clock(b.at) : `${monthDay(b.at)} ${clock(b.at)}`}</span><b>${b.role === 'user' ? '사용자' : '피클'}</b><span>${b.text}</span></li>`;
            })}</ol>`
      }`
}</div>`;

function suspensionCard(ctx: AppContext, p: Person, query: string, error: string | undefined): Html | '' {
  const action = (path: string) => `/admin/users/${p.id}/${path}${query}`;
  if (p.suspendedAt) {
    return html`<div class="card"><h3 class="top">계정 정지</h3><dl><dt>정지한 때</dt><dd>${fullDate(p.suspendedAt)} ${clock(p.suspendedAt)}</dd><dt>까닭</dt><dd>${p.suspensionReason ?? '—'}</dd></dl><form method="post" action="${action('unsuspend')}" class="acts"><button class="b">정지 풀기</button></form></div>`;
  }
  // 관리자 자신과 다른 관리자는 정지할 수 없다.
  if (ctx.config.admins?.has(p.id)) return '';
  return html`<div class="card"><h3 class="top">계정 정지</h3>${fieldError('suspend-error', error)}<form method="post" action="${action('suspend')}" class="acts top"><label class="grow">까닭(사용자에게 보여요)<input class="in wide" name="reason" maxlength="${REASON_MAX}" required pattern=".*\\S.*"${invalid('suspend-error', error)}></label><button class="b d">정지</button></form></div>`;
}

async function personPage(ctx: AppContext, call: AdminCall, p: Person, shown: Shown = {}): Promise<AdminReply> {
  const now = new Date(ctx.now());
  const settings = await usageSettings(ctx.db);
  const query = keep(searched(call.query), shownOf(call.query));
  const detail = html`<section id="user" tabindex="-1" aria-labelledby="user-name"><div class="card"><h2 id="user-name">${nameOf(p)}${chips(p)}</h2><dl><dt>피클 ID</dt><dd>${p.pickleId ?? '—'}</dd><dt>가입</dt><dd>${fullDate(p.createdAt)}</dd><dt>마지막 사용</dt><dd>${lastUsedText(p, now)}</dd></dl></div>${
    settings.dailyUnits > 0 ? await usageCard(ctx, p, settings, query, shown.errors?.count) : ''
  }${transcriptCard(p, now, query, shown)}${suspensionCard(ctx, p, query, shown.errors?.suspend)}</section>`;
  return { body: html`<div class="two users">${await listColumn(ctx, call, p.id)}${detail}</div>`, ...(shown.errors ? { status: 400 } : {}) };
}

/** 주소의 사람. 없거나 지웠거나 지우는 중이면 404. id 는 `ADMIN_USERS` 와 견줄 수 있게 소문자다. */
async function personOf(ctx: AppContext, call: AdminCall): Promise<Person> {
  const id = (call.params.id ?? '').toLowerCase();
  const [person] = UUID.test(id) ? await people(ctx, eq(users.id, id)).limit(1) : [];
  if (!person) throw new ApiError(404, 'not_found', '없는 사용자예요');
  return person;
}

/** 사용량 한도를 끈 서버는 초기화와 티켓이 없다. */
async function usageOn(ctx: AppContext): Promise<UsageSettings> {
  const settings = await usageSettings(ctx.db);
  if (settings.dailyUnits === 0) throw new ApiError(404, 'usage_disabled', '사용량 한도를 끈 서버예요');
  return settings;
}

export const usersTab: AdminTab = {
  id: 'users',
  label: '사용자',
  routes: (routes, ctx) => {
    const back = (call: AdminCall, p: Person, message: string): AdminReply => ({ redirect: `/admin/users/${p.id}${keep(searched(call.query), shownOf(call.query))}`, notice: message });
    const record = (call: AdminCall, p: Person, action: 'usage.reset' | 'ticket.grant' | 'user.suspend' | 'user.unsuspend') => (tx: DbExecutor) =>
      recordAdminAction(tx, { by: call.admin.id, action, target: p.id, at: new Date(ctx.now()) });

    routes.get('', async (call) => ({ body: html`<div class="two users">${await listColumn(ctx, call)}<div></div></div>` }));
    routes.get(':id', async (call) => personPage(ctx, call, await personOf(ctx, call)));

    routes.post(':id/reset', async (call) => {
      const settings = await usageOn(ctx);
      const p = await personOf(ctx, call);
      await resetUsage(ctx.db, ctx.redis, p.id, { now: new Date(ctx.now()), record: record(call, p, 'usage.reset') }, settings);
      return back(call, p, '사용량을 0으로 되돌렸어요');
    });

    routes.post(':id/tickets', async (call) => {
      const settings = await usageOn(ctx);
      const p = await personOf(ctx, call);
      const { kind = '', count = '', key = '' } = call.form;
      if (!Object.hasOwn(KINDS, kind) || !UUID.test(key)) throw new ApiError(400, 'bad_request', '요청이 올바르지 않아요');
      const n = /^\d{1,3}$/.test(count) ? Number(count) : 0;
      if (n < 1 || n > TICKETS_MAX) return personPage(ctx, call, p, { errors: { count: `장수는 1부터 ${TICKETS_MAX}까지 적어 주세요` } });
      await grantAdminTickets(ctx.db, ctx.redis, p.id, { key, kind: kind as TicketKind, n, now: new Date(ctx.now()), record: record(call, p, 'ticket.grant') }, settings);
      // 같은 요청이 다시 온 것이어도 준 것은 이 장수다.
      return back(call, p, `${KINDS[kind as TicketKind]} ${n}장을 줬어요`);
    });

    // 주소에 까닭과 대화가 남지 않게 POST 의 답으로 그린다.
    routes.post(':id/transcript', async (call) => {
      const p = await personOf(ctx, call);
      const bubbles = await openTranscript(ctx.db, { by: call.admin.id, userId: p.id, reason: call.form.reason ?? '', at: new Date(ctx.now()) });
      return personPage(ctx, call, p, bubbles ? { bubbles } : { errors: { reason: '까닭을 적어 주세요' } });
    });

    routes.post(':id/suspend', async (call) => {
      const p = await personOf(ctx, call);
      if (ctx.config.admins?.has(p.id)) throw new ApiError(403, 'admin', '관리자는 정지할 수 없어요');
      const reason = (call.form.reason ?? '').trim().slice(0, REASON_MAX);
      if (!reason) return personPage(ctx, call, p, { errors: { suspend: '까닭을 적어 주세요' } });
      await suspendAccount(ctx.db, ctx.redis, p.id, reason, new Date(ctx.now()), ctx.rooms ?? undefined, record(call, p, 'user.suspend'));
      return back(call, p, '정지했어요');
    });

    routes.post(':id/unsuspend', async (call) => {
      const p = await personOf(ctx, call);
      await releaseAccount(ctx.db, p.id, record(call, p, 'user.unsuspend'));
      return back(call, p, '정지를 풀었어요');
    });
  },
  css: `
.users ul.list>li:has(>[aria-current]){background:#E9F5EE}
.users .find{width:100%;margin-bottom:10px}
.users section{min-width:0}
.users h2,.users .t>span:first-child{min-width:0;overflow-wrap:anywhere}
.users .t>.chip,.users .t>.s{flex:none;white-space:nowrap}
.users .notice{margin-top:12px}
.users h3.top{margin-top:0}
.users .top{margin-top:0}
.users .grow{flex:1 1 180px}
.users .acts.top{align-items:flex-end}
.users .count{width:88px}
.users progress{display:block;width:100%;height:8px;margin:6px 0 12px;border:0;border-radius:4px;overflow:hidden;background:var(--alt);appearance:none}
.users progress::-webkit-progress-bar{background:var(--alt)}
.users progress::-webkit-progress-value{background:var(--g)}
.users progress::-moz-progress-bar{background:var(--g)}
.users .msgs{list-style:none;margin:10px 0 0;padding:0}
.users .msg{display:grid;grid-template-columns:minmax(44px,max-content) 44px minmax(0,1fr);gap:8px;padding:7px 0;border-bottom:1px solid var(--ln)}
.users .msg>span:last-child{white-space:pre-wrap}
`,
};
