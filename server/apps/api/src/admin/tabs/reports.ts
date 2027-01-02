// 문제 신고 칸(명세 24): 새것부터의 목록, 신고 하나의 글·첨부·함께 보낸 말풍선, 확인함.
import { Readable } from 'node:stream';
import { and, asc, count, desc, eq, isNull, type SQL } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { artifacts, pickles, reports, users } from '@pickle/db';
import type { ReportKind } from '@pickle/protocol';
import type { AppContext } from '../../app.js';
import { html, type Html } from '../../html.js';
import { ApiError } from '../../http.js';
import { moreList, PAGE_SIZE, shownOf } from '../list.js';
import type { AdminCall, AdminTab } from '../tab.js';
import { maskBubbles } from '../transcript.js';
import { dayLabel } from '../when.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 앱의 문제 신고 화면이 부르는 이름과 같다. */
const KINDS: Record<ReportKind, string> = {
  account: '계정',
  chat: '채팅',
  voice: '음성·아바타',
  friends: '친구·다른 피클',
  privacy: '개인정보·공개 범위',
  profile: '프로필',
  apps: '연결된 앱',
  other: '기타',
};
/** 브라우저에 그림·동영상으로 내는 꼴. 나머지는 내려받기만 한다(SVG 처럼 스크립트를 담는 것을 막는다). */
const INLINE = /^(image\/(png|jpeg|gif|webp|heic)|video\/(mp4|webm|quicktime|x-msvideo))$/;

const noReport = () => new ApiError(404, 'not_found', '없는 신고예요');
const noFile = () => new ApiError(404, 'not_found', '없는 파일이에요');

/** 새것부터. 같은 때면 id 로 차례를 고정한다(더 보기에서 빠지거나 겹치지 않게). */
function reportRows(ctx: AppContext, where?: SQL) {
  return ctx.db
    .select({ report: reports, name: users.name, pickleId: pickles.contactId, deletedAt: users.deletedAt, deletingAt: users.deletingAt })
    .from(reports)
    .innerJoin(users, eq(users.id, reports.userId))
    .leftJoin(pickles, eq(pickles.userId, reports.userId))
    .where(where)
    .orderBy(desc(reports.createdAt), desc(reports.id));
}

type Row = Awaited<ReturnType<typeof reportRows>>[number];
type File = typeof artifacts.$inferSelect;

/** 더 본 수를 잇는 주소의 꼬리. */
const keep = (show: number): string => (show > PAGE_SIZE ? `?show=${show}` : '');

const stateChip = (seenAt: Date | null): Html => (seenAt ? html`<span class="chip">확인함</span>` : html`<span class="chip r">새 신고</span>`);

async function listColumn(ctx: AppContext, call: AdminCall, selected?: string): Promise<Html> {
  const show = shownOf(call.query);
  const now = new Date(ctx.now());
  const rows = await reportRows(ctx).limit(show + 1);
  const base = selected ? `/admin/reports/${selected}` : '/admin/reports';
  return html`<div>${moreList({
    rows,
    show,
    href: (n) => `${base}${keep(n)}`,
    item: ({ report: r }) =>
      html`<a class="row" href="/admin/reports/${r.id}${keep(show)}#report"${r.id === selected ? html` aria-current="true"` : ''}><div class="t">${stateChip(r.seenAt)}<span>${KINDS[r.kind]}</span><span class="s">${dayLabel(r.createdAt, now)}</span></div><div class="s one">${r.body.split('\n', 1)[0]}</div></a>`,
  })}</div>`;
}

const reportId = (call: AdminCall): string => {
  const id = (call.params.id ?? '').toLowerCase();
  if (!UUID.test(id)) throw noReport();
  return id;
};

async function reportOf(ctx: AppContext, call: AdminCall): Promise<Row> {
  const [row] = await reportRows(ctx, eq(reports.id, reportId(call))).limit(1);
  if (!row) throw noReport();
  return row;
}

function attachmentTiles(ctx: AppContext, files: File[]): Html | '' {
  if (files.length === 0) return '';
  const seen = { 그림: 0, 동영상: 0 };
  return html`<div class="files">${files.map((f) => {
    const word = f.mime.startsWith('video/') ? '동영상' : '그림';
    const label = `${word} ${(seen[word] += 1)}`;
    const blocked = f.deletedAt ? '지워진 파일' : f.scan === 'flagged' ? '위험한 파일로 보여 열 수 없어요' : ctx.store ? null : '지금은 파일을 읽을 수 없어요';
    if (blocked) return html`<span class="gone">${label} · ${blocked}</span>`;
    const src = `/admin/reports/${f.reportId}/files/${f.id}`;
    return word === '동영상'
      ? html`<video controls preload="metadata" src="${src}" aria-label="${label}"></video>`
      : html`<a href="${src}" target="_blank"><img src="${src}" alt="${label}"></a>`;
  })}</div>`;
}

async function detail(ctx: AppContext, call: AdminCall, row: Row): Promise<Html> {
  const { report: r } = row;
  const files = await ctx.db.select().from(artifacts).where(eq(artifacts.reportId, r.id)).orderBy(asc(artifacts.createdAt), asc(artifacts.id));
  // 신고는 피클의 말풍선에서만 연다. 대화 열람과 같은 규칙으로 가린다.
  const bubble = r.messageText === null ? null : maskBubbles([{ role: 'pickle', text: r.messageText }])[0]!.text;
  const gone = row.deletedAt || row.deletingAt;
  const device = [r.os, r.model].filter(Boolean).join(' · ');
  return html`<section id="report" tabindex="-1" aria-labelledby="report-kind"><div class="card"><h2 id="report-kind">${KINDS[r.kind]}</h2><p class="text">${r.body}</p>${attachmentTiles(ctx, files)}${
    bubble === null ? '' : html`<h3>함께 보낸 말풍선</h3><div class="s text">${bubble}</div>`
  }<h3>보낸 사람</h3><dl><dt>사용자</dt><dd>${gone ? '지운 계정' : `${row.name || '이름 없음'} · ${row.pickleId ?? '피클 ID 없음'}`}</dd><dt>앱</dt><dd>${r.appVersion ?? '—'}</dd><dt>기기</dt><dd>${device || '—'}</dd></dl><div class="acts">${
    r.seenAt ? '' : html`<form method="post" action="/admin/reports/${r.id}/seen${keep(shownOf(call.query))}"><button class="b p">확인함으로 바꾸기</button></form>`
  }${gone ? '' : html`<a class="b" href="/admin/users/${r.userId}#user">사용자 보기</a>`}</div></div></section>`;
}

/** `Range` 하나. 없거나 읽지 못하면 null(전부 보낸다), 파일 밖이면 false. */
function rangeOf(header: string | undefined, size: number): { start: number; end: number } | false | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(size - Number(m[2]), 0);
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : false;
}

async function* slice(source: Readable, start: number, end: number): AsyncGenerator<Buffer> {
  let at = 0;
  for await (const chunk of source as AsyncIterable<Buffer>) {
    const next = at + chunk.length;
    if (next > start) yield chunk.subarray(Math.max(start - at, 0), end + 1 - at);
    if (next > end) return;
    at = next;
  }
}

/** 그 신고에 붙은 파일만. 그림·동영상 태그로만 읽히게 내고, 주소로 바로 열어도 아무것도 돌지 않는다. */
async function sendFile(ctx: AppContext, call: AdminCall, reply: FastifyReply): Promise<FastifyReply> {
  const report = reportId(call);
  const id = call.params.fileId ?? '';
  const [file] = UUID.test(id) ? await ctx.db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.reportId, report))).limit(1) : [];
  if (!file || file.deletedAt) throw noFile();
  if (file.scan === 'flagged') throw new ApiError(403, 'file_flagged', '위험한 파일로 보여 열 수 없어요');
  const unreadable = new ApiError(503, 'storage_unavailable', '지금은 파일을 읽을 수 없어요');
  if (!ctx.store) throw unreadable;
  const range = rangeOf(call.req.headers.range, file.size);
  if (range === false) return reply.code(416).header('content-range', `bytes */${file.size}`).send();
  const data = await ctx.store.getStream(file.objectKey).catch(() => {
    throw unreadable;
  });
  if (!data) throw noFile();
  const inline = INLINE.test(file.mime);
  void reply
    .header('content-security-policy', "default-src 'none'; sandbox")
    .header('cross-origin-resource-policy', 'same-origin')
    .header('content-disposition', inline ? 'inline' : 'attachment')
    .header('accept-ranges', 'bytes')
    .type(inline ? file.mime : 'application/octet-stream');
  // iOS 브라우저는 부분 요청에 답하지 않는 동영상을 틀지 않는다.
  if (!range) return reply.header('content-length', file.size).send(data);
  return reply
    .code(206)
    .header('content-range', `bytes ${range.start}-${range.end}/${file.size}`)
    .header('content-length', range.end - range.start + 1)
    .send(Readable.from(slice(data, range.start, range.end), { objectMode: false }));
}

export const reportsTab: AdminTab = {
  id: 'reports',
  label: '문제 신고',
  count: async ({ db }) => (await db.select({ n: count() }).from(reports).where(isNull(reports.seenAt)))[0]!.n,
  routes: (routes, ctx) => {
    routes.get('', async (call) => ({ body: html`<div class="two reports">${await listColumn(ctx, call)}<div></div></div>` }));
    routes.get(':id', async (call) => {
      const row = await reportOf(ctx, call);
      return { body: html`<div class="two reports">${await listColumn(ctx, call, row.report.id)}${await detail(ctx, call, row)}</div>` };
    });
    routes.post(':id/seen', async (call) => {
      const { report } = await reportOf(ctx, call);
      // 처음 확인한 때만 남긴다.
      await ctx.db.update(reports).set({ seenAt: new Date(ctx.now()) }).where(and(eq(reports.id, report.id), isNull(reports.seenAt)));
      return { redirect: `/admin/reports/${report.id}${keep(shownOf(call.query))}`, notice: '확인함으로 바꿨어요' };
    });
    routes.file(':id/files/:fileId', (call, reply) => sendFile(ctx, call, reply));
  },
  css: `
.reports ul.list>li:has(>[aria-current]){background:#E9F5EE}
.reports section{min-width:0}
.reports h2{margin-bottom:10px}
.reports .t>span:nth-child(2){min-width:0}
.reports .t>.chip,.reports .t>.s{flex:none;white-space:nowrap}
.reports .text{margin:0 0 12px;white-space:pre-wrap}
.reports .files{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-start}
.reports .files img{display:block;width:64px;height:84px;object-fit:cover;border-radius:8px;background:var(--alt)}
.reports .files video{display:block;width:100%;max-width:320px;max-height:360px;border-radius:8px;background:var(--alt)}
.reports .gone{padding:8px 10px;border-radius:8px;background:var(--alt);color:var(--sub);font-size:12px}
`,
};
