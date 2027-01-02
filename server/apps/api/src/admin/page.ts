// 관리자 화면의 틀: 머리(이름·로그아웃), 칸, 알림.
import type { FastifyReply } from 'fastify';
import { html, type Html } from '../html.js';
import type { AdminUser } from './session.js';
import type { AdminTab } from './tab.js';

// 로그인 화면은 `form-action` 을 빼고 보낸다: 외부 로그인은 폼을 보낸 뒤 발급자로 넘어가는데, 브라우저가 그 넘어감도 막는다.
export const CSP_OPEN_FORMS = "default-src 'none'; img-src 'self'; media-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'";
export const CSP = `${CSP_OPEN_FORMS}; form-action 'self'`;

export const sendDocument = (reply: FastifyReply, status: number, title: string, body: Html): FastifyReply =>
  reply
    .code(status)
    .type('text/html; charset=utf-8')
    .send(
      html`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="/admin/admin.css"></head><body>${body}</body></html>`.text,
    );

// 결과는 화면이 열리면 초점이 가서 화면 낭독기가 읽는다.
export const notice = (message: string): Html => html`<p class="notice" role="status" tabindex="-1" autofocus>${message}</p>`;
export const failure = (message: string): Html => html`<p class="error" role="alert" tabindex="-1" autofocus>${message}</p>`;

export const LOGIN_ERRORS = { failed: '로그인하지 못했어요. 다시 해 주세요', denied: '들어갈 수 없는 계정이에요' };
/** 로그인 화면으로 돌아가 까닭을 보인다. */
export const toLogin = (reply: FastifyReply, error: keyof typeof LOGIN_ERRORS) => reply.redirect(`/admin?error=${error}`, 303);

export function shell(o: { admin: AdminUser; tabs: { tab: AdminTab; count: number }[]; current: string | null; notice: string | null; body: Html }): Html {
  return html`<div class="page"><header><b>피클 관리자</b><span class="me">${o.admin.label}</span><form method="post" action="/admin/logout"><button class="b">로그아웃</button></form></header><nav aria-label="칸">${o.tabs.map(
    ({ tab, count }) => html`<a href="/admin/${tab.id}"${tab.id === o.current ? html` aria-current="page"` : ''}>${tab.label}${count > 0 ? html` <span class="n">${count}</span>` : ''}</a>`,
  )}</nav><main>${o.tabs.map(({ tab }) => (tab.id === o.current ? html`<h1 class="sr">${tab.label}</h1>` : ''))}${o.notice ? notice(o.notice) : ''}${o.body}</main></div>`;
}
