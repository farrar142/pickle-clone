// 다섯 칸이 틀에 걸리는 모양. 칸마다 파일 하나(`tabs/`)가 수·길·화면·스타일을 낸다.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../app.js';
import type { Html } from '../html.js';
import type { AdminUser } from './session.js';

export interface AdminCall {
  req: FastifyRequest;
  admin: AdminUser;
  params: Record<string, string | undefined>;
  query: Record<string, string | undefined>;
  /** 폼의 값. GET 이면 비어 있다. */
  form: Record<string, string | undefined>;
}

export type AdminReply =
  /** 틀 안에 그린다. 입력을 받지 못했으면 `status` 를 400 으로 두고 그 칸에 말한다. */
  | { body: Html; status?: number }
  /** 303 으로 보낸다. `notice` 는 다음 화면이 한 번 읽어 준다. */
  | { redirect: string; notice?: string };

/** 여기 건 길은 모두 관리자 세션이 있어야 하고, POST 는 다른 사이트에서 오면 막힌다. 경로는 칸 아래(`''`, `':id'`)다. */
export interface TabRoutes {
  get(path: string, view: (call: AdminCall) => Promise<AdminReply>): void;
  post(path: string, act: (call: AdminCall) => Promise<AdminReply>): void;
  /** 첨부처럼 화면이 아닌 답. */
  file(path: string, send: (call: AdminCall, reply: FastifyReply) => Promise<FastifyReply>): void;
}

export interface AdminTab {
  /** 주소 `/admin/<id>`. */
  id: string;
  label: string;
  /** 처리할 것의 수. 0 이면 보이지 않는다. */
  count?: (ctx: AppContext) => Promise<number>;
  routes: (routes: TabRoutes, ctx: AppContext) => void;
  /** 이 칸만 쓰는 스타일. `/admin/admin.css` 에 붙는다(페이지 안의 `style` 은 CSP 가 막는다). */
  css?: string;
}
