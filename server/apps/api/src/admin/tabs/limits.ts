// 한도 칸(명세 24): 서버 전체의 한도를 보고 고친다. 값의 판정과 저장은 `@pickle/events` 의 한도가 한다.
import { LIMIT_KEYS, limitRange, limitStatus, saveLimits, type LimitChanges, type LimitKey, type LimitStatus } from '@pickle/events';
import type { AppContext } from '../../app.js';
import { html, type Html } from '../../html.js';
import { ApiError } from '../../http.js';
import { recordAdminAction } from '../actions.js';
import { failure } from '../page.js';
import type { AdminCall, AdminReply, AdminTab } from '../tab.js';

interface Field {
  key: LimitKey;
  label: string;
  unit?: string;
}

const GROUPS: readonly { id: string; title: string; fields: readonly Field[] }[] = [
  {
    id: 'usage',
    title: '사용량',
    fields: [
      { key: 'usageDailyUnits', label: '하루' },
      { key: 'usageWeeklyUnits', label: '한 주' },
      { key: 'usageMonthlyUnits', label: '한 달' },
      { key: 'usageYearlyUnits', label: '한 해' },
    ],
  },
  {
    id: 'calls',
    title: '통화·받아쓰기',
    fields: [
      { key: 'callMaxMinutes', label: '통화 한 번', unit: '분' },
      { key: 'callMaxConcurrent', label: '동시 통화', unit: '통' },
      { key: 'callStartsPerMinute', label: '1분에 거는 통화', unit: '번' },
      { key: 'dictationMaxSeconds', label: '받아쓰기 한 번', unit: '초' },
    ],
  },
  {
    id: 'etc',
    title: '그 밖',
    fields: [
      { key: 'inviteLinkMax', label: '초대 링크', unit: '개' },
      { key: 'inviteLinkTtlDays', label: '초대 링크 만료', unit: '일' },
      { key: 'exploreRefreshesPerDay', label: '하루 제안 새로 고침', unit: '번' },
      { key: 'takeoverHoldSeconds', label: '화면 넘겨받고 기다리기', unit: '초' },
      { key: 'takeoverDriveSeconds', label: '화면 직접 조작', unit: '초' },
      { key: 'reportsPerDay', label: '하루 문제 신고', unit: '건' },
    ],
  },
];

const PERIOD_KEYS: readonly LimitKey[] = ['usageWeeklyUnits', 'usageMonthlyUnits', 'usageYearlyUnits'];

const shown = (value: number | null): string => (value === null ? '' : value.toLocaleString('en-US'));

/** 적은 글에서 빈칸과 천 단위 쉼표를 뺀다. 천 단위가 아닌 쉼표는 남아 수가 되지 않는다. */
function plain(raw: string): string {
  const text = raw.trim();
  return /^-?\d{1,3}(,\d{3})+$/.test(text) ? text.replaceAll(',', '') : text;
}

/** 빈 칸은 「제한 없음」, 정수가 아닌 글은 저장이 받지 않는 NaN. */
const numberOf = (text: string): number | null => (text === '' ? null : /^-?\d+$/.test(text) ? Number(text) : NaN);

/** 저장이 받지 않은 칸의 까닭. */
function why(key: LimitKey, raw: string): string {
  const text = plain(raw);
  const { min, max } = limitRange(key);
  if (text === '') return '비울 수 없어요';
  const n = numberOf(text)!;
  if (Number.isNaN(n)) return '정수로 적어 주세요';
  if (n < min) return `${min} 이상으로 적어 주세요`;
  return key === 'dictationMaxSeconds' ? `${max} 이하로 적어 주세요` : '너무 큰 수예요';
}

/** 폼 하나의 모습. 적던 값과, 화면을 열 때의 값(`was`)·판(`revision`)을 함께 든다. */
interface Draft {
  revision: number;
  fields: Record<LimitKey, { typed: string; was: string; toEnv: boolean; error?: string; note?: string }>;
}

const draftOf = (revision: number, field: (key: LimitKey) => Draft['fields'][LimitKey]): Draft => ({
  revision,
  fields: Object.fromEntries(LIMIT_KEYS.map((key) => [key, field(key)])) as Draft['fields'],
});

const fresh = ({ revision, limits }: LimitStatus): Draft =>
  draftOf(revision, (key) => ({ typed: shown(limits[key].value), was: shown(limits[key].value), toEnv: false }));

/** 보낸 폼. 없는 칸은 손대지 않은 것이다. */
function submitted(form: AdminCall['form'], status: LimitStatus): Draft {
  if (!/^\d{1,9}$/.test(form.revision ?? '')) throw new ApiError(400, 'bad_request', '요청이 올바르지 않아요');
  return draftOf(Number(form.revision), (key) => {
    const was = form[`was-${key}`] ?? shown(status.limits[key].value);
    return { typed: form[key] ?? was, was, toEnv: form[`env-${key}`] !== undefined };
  });
}

const edited = (f: Draft['fields'][LimitKey]): boolean => plain(f.typed) !== plain(f.was);

/** 고친 칸만. 「환경값 사용」은 적은 값보다 앞선다. */
const changesOf = (draft: Draft): LimitChanges =>
  Object.fromEntries(
    LIMIT_KEYS.flatMap((key): [LimitKey, number | null | 'env'][] => {
      const f = draft.fields[key];
      if (f.toEnv) return [[key, 'env']];
      return edited(f) ? [[key, numberOf(plain(f.typed))]] : [];
    }),
  ) as LimitChanges;

/** 그 사이에 바뀐 화면: 적던 값만 남기고 나머지는 지금 값으로 한다. 같은 칸을 둘 다 고쳤으면 지금 값을 함께 보인다. */
function rebased(mine: Draft, status: LimitStatus): Draft {
  const now = fresh(status);
  return draftOf(now.revision, (key) => {
    const f = mine.fields[key];
    const current = now.fields[key].was;
    const note = edited(f) && plain(f.was) !== plain(current) ? { note: `지금 값: ${current || '제한 없음'}` } : {};
    return { typed: edited(f) ? f.typed : current, was: current, toEnv: f.toEnv, ...note };
  });
}

function row({ key, label, unit }: Field, group: string, draft: Draft, status: LimitStatus, focus: LimitKey | undefined): Html {
  const f = draft.fields[key];
  const { source } = status.limits[key];
  const off = PERIOD_KEYS.includes(key) && status.limits.usageDailyUnits.value === 0;
  const described = [key === focus && 'unsaved', f.error && `error-${key}`, unit && `unit-${key}`, off && `off-${key}`, f.note && `note-${key}`, source !== 'saved' && `source-${key}`].filter(Boolean).join(' ');
  return html`<div class="lim"><div><label for="${key}">${label}</label>${
    source === 'saved'
      ? html` <span class="chip g">저장함</span><label class="env"><input type="checkbox" name="env-${key}" value="1" aria-label="${group} ${label} 환경값 사용"${f.toEnv ? html` checked` : ''}> 환경값 사용</label>`
      : html`<div class="s" id="source-${key}">${source === 'env' ? '환경값' : '기본값'}</div>`
  }${off ? html`<div class="s" id="off-${key}">하루 한도가 0 이라 꺼짐</div>` : ''}${f.note ? html`<div class="s" id="note-${key}">${f.note}</div>` : ''}</div><input class="in" id="${key}" name="${key}" value="${f.typed}" inputmode="numeric"${
    limitRange(key).nullable ? html` placeholder="제한 없음"` : ''
  }${described ? html` aria-describedby="${described}"` : ''}${f.error ? html` aria-invalid="true"` : ''}${key === focus ? html` autofocus` : ''}><span class="s"${unit ? html` id="unit-${key}"` : ''}>${unit ?? ''}</span><input type="hidden" name="was-${key}" value="${f.was}">${
    f.error ? html`<p class="error" id="error-${key}">${f.error}</p>` : ''
  }</div>`;
}

/** `conflict` 는 그 사이에 바뀐 화면. 틀린 칸이 있으면 첫 칸에 초점이 가서 저장하지 않았다는 말과 까닭을 함께 읽는다. */
function page(draft: Draft, status: LimitStatus, conflict = false): Html {
  const focus = LIMIT_KEYS.find((key) => draft.fields[key].error);
  return html`${conflict ? failure('다른 곳에서 바뀌었어요') : ''}${focus ? html`<p class="error" id="unsaved">저장하지 않았어요</p>` : ''}<form method="post" action="/admin/limits" class="limits" autocomplete="off"><input type="hidden" name="revision" value="${draft.revision}">${GROUPS.map(
    (g, i) =>
      html`${i === 0 ? html`<h2 id="group-${g.id}">${g.title}</h2>` : html`<h3 id="group-${g.id}">${g.title}</h3>`}<div class="box" role="group" aria-labelledby="group-${g.id}">${g.fields.map((f) =>
        row(f, g.title, draft, status, focus),
      )}</div>`,
  )}<div class="bot"><a class="b" href="/admin/limits">되돌리기</a><button class="b p">저장</button></div></form>`;
}

async function save(ctx: AppContext, call: AdminCall): Promise<AdminReply> {
  const mine = submitted(call.form, await limitStatus(ctx.db));
  const changes = changesOf(mine);
  if (Object.keys(changes).length === 0) return { redirect: '/admin/limits', notice: '바뀐 것이 없어요' };
  const saved = await ctx.db.transaction(async (tx) => {
    const result = await saveLimits(tx, { revision: mine.revision, changes });
    if (result.ok) await recordAdminAction(tx, { by: call.admin.id, action: 'limits.save', at: new Date(ctx.now()) });
    return result;
  });
  if (saved.ok) return { redirect: '/admin/limits', notice: '저장했어요' };
  const status = await limitStatus(ctx.db);
  if (saved.reason === 'conflict') return { status: 409, body: page(rebased(mine, status), status, true) };
  for (const key of saved.keys) mine.fields[key].error = why(key, mine.fields[key].typed);
  return { status: 400, body: page(mine, status) };
}

export const limitsTab: AdminTab = {
  id: 'limits',
  label: '한도',
  routes: (routes, ctx) => {
    routes.get('', async () => {
      const status = await limitStatus(ctx.db);
      return { body: page(fresh(status), status) };
    });
    routes.post('', (call) => save(ctx, call));
  },
  css: `
.limits{max-width:640px}
.limits .box{background:var(--sf);border:1px solid var(--ln);border-radius:12px;overflow:hidden}
.limits .lim{display:grid;grid-template-columns:minmax(0,1fr) 130px 44px;gap:4px 10px;align-items:center;padding:9px 16px;border-bottom:1px solid var(--ln)}
.limits .lim:last-child{border:0}
.limits .lim>.in{width:100%;text-align:right}
.limits .lim>.in[aria-invalid]{border-color:var(--er)}
.limits .lim>.error{grid-column:1/-1;margin:0}
.limits .env{display:flex;gap:6px;align-items:center;min-height:32px;color:var(--sub);font-size:13px}
.limits .lim:has(.env input:checked)>.in{opacity:.5}
.limits .bot{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
@media(max-width:600px){.limits .lim{grid-template-columns:minmax(0,1fr) 110px 24px;padding:9px 12px}}
`,
};
