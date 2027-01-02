// 번호 차단 칸(명세 24). 번호는 해시만 남기고, 주소·로그·관리 기록에 적지 않는다.
import { blockPhoneNumber, phoneNumberHash, unblockPhoneNumber } from '@pickle/events';
import { normalizePhoneNumber } from '@pickle/protocol';
import type { AppContext } from '../../app.js';
import { html } from '../../html.js';
import { ApiError } from '../../http.js';
import { recordAdminAction } from '../actions.js';
import type { AdminCall, AdminReply, AdminTab } from '../tab.js';

const OFF = '번호 차단이 꺼져 있어요';

/** `phone-block` 명령이 보는 키와 같다. */
const hashKey = (): string | null => process.env.PHONE_NUMBER_HASH_KEY?.trim() || null;

function page(wrong?: string): AdminReply {
  const form = html`<form method="post" action="/admin/phone/block" class="acts"><input class="in number" type="tel" name="number" value="${wrong ?? ''}" placeholder="전화번호" aria-label="전화번호" autocomplete="off" required${
    wrong === undefined ? '' : html` aria-invalid="true" aria-describedby="number-error" autofocus`
  }><button class="b d">차단</button><button class="b" formaction="/admin/phone/unblock">차단 풀기</button></form><p class="s">번호는 저장하지 않아 차단한 번호의 목록은 볼 수 없어요.</p>`;
  return {
    body: html`<section class="phone"><h2>번호 차단</h2><div class="card">${wrong === undefined ? '' : html`<p class="error" role="alert" id="number-error">전화번호를 확인해 주세요</p>`}${
      hashKey() ? form : html`<p class="s">${OFF}</p>`
    }</div></section>`,
    ...(wrong === undefined ? {} : { status: 400 }),
  };
}

/** 폼의 번호를 해시로 바꿔 [done] 에 넘긴다. 잘못된 번호면 그 칸에 말한다. */
async function withNumber(call: AdminCall, done: (hash: string) => Promise<string>): Promise<AdminReply> {
  const key = hashKey();
  if (!key) throw new ApiError(404, 'phone_block_disabled', OFF);
  const typed = call.form.number ?? '';
  const number = normalizePhoneNumber(typed);
  if (!number) return page(typed);
  return { redirect: '/admin/phone', notice: await done(phoneNumberHash(number, key)) };
}

const record = (ctx: AppContext, call: AdminCall, db: Parameters<typeof recordAdminAction>[0], action: 'phone.block' | 'phone.unblock') =>
  recordAdminAction(db, { by: call.admin.id, action, at: new Date(ctx.now()) });

export const phoneTab: AdminTab = {
  id: 'phone',
  label: '번호 차단',
  routes: (routes, ctx) => {
    routes.get('', async () => page());

    routes.post('block', (call) =>
      withNumber(call, async (hash) => {
        await ctx.db.transaction(async (tx) => {
          await blockPhoneNumber(tx, hash, null, new Date(ctx.now()));
          await record(ctx, call, tx, 'phone.block');
        });
        return '차단했어요';
      }),
    );

    routes.post('unblock', (call) =>
      withNumber(call, (hash) =>
        ctx.db.transaction(async (tx) => {
          if (!(await unblockPhoneNumber(tx, hash))) return '차단 목록에 없어요';
          await record(ctx, call, tx, 'phone.unblock');
          return '풀었어요';
        }),
      ),
    );
  },
  css: `
.phone .acts{margin-top:0}
.phone .number{flex:1 1 180px}
.phone .card>p.s{margin:10px 0 0}
`,
};
