// 서버가 그리는 HTML 의 이스케이프와 폼.
import type { FastifyInstance } from 'fastify';

export const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 이미 안전한 HTML. [html] 만 만든다. */
export class Html {
  constructor(readonly text: string) {}
}

export type HtmlValue = Html | string | number | null | undefined | false | readonly HtmlValue[];

const render = (v: HtmlValue): string => {
  if (v instanceof Html) return v.text;
  if (v === null || v === undefined || v === false) return '';
  return typeof v === 'object' ? v.map(render).join('') : escape(String(v));
};

/**
 * 끼워 넣는 값은 모두 이스케이프한다([Html] 은 그대로). 속성 값은 따옴표로 감싼다.
 * 주소의 스킴은 보지 않으므로 사용자가 적은 주소를 `href` 에 넣는 곳은 http·https 를 따로 확인한다.
 */
export const html = (strings: TemplateStringsArray, ...values: HtmlValue[]): Html =>
  new Html(strings.reduce((out, s, i) => out + s + render(values[i]), ''));

/** HTML 폼의 본문. 부른 범위(`register` 안)에만 건다. */
export const formParser = (scope: FastifyInstance, bodyLimit = 4096): void => {
  scope.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
};
