import { Marked } from 'marked';
import sanitizeHtml from 'sanitize-html';

/** `/render` 응답에 붙이는 CSP: 스크립트·외부 요청·프레임·폼 전부 금지. 스타일은 문서에 넣은 것만. */
export const RENDER_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// marked 의 GFM 기본은 홑 `~` 짝에도 취소선을 건다(`2/27~3/1(토~월)` 이 지워진 글로 보인다, F14). `~~` 짝에만 건다.
const DEL_DOUBLE = /^(~~)(?=[^\s~])((?:\\[\s\S]|[^\\])*?(?:\\[\s\S]|[^\s~\\]))\1(?=[^~]|$)/;
const marked = new Marked({
  gfm: true,
  breaks: false,
  tokenizer: {
    del(src) {
      const m = DEL_DOUBLE.exec(src);
      if (!m) return undefined;
      return { type: 'del', raw: m[0], text: m[2]!, tokens: this.lexer.inlineTokens(m[2]!) };
    },
  },
});

// md 안의 원시 HTML 도 정화 대상이다. 허용 목록 밖은 태그째 지우고(스크립트·스타일은 내용까지), 이벤트 속성·외부 리소스(이미지·iframe)는 남기지 않는다.
const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'blockquote', 'pre', 'code', 'em', 'strong', 'del', 'a', 'ul', 'ol', 'li',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'span', 'div', 'sup', 'sub',
  ],
  allowedAttributes: { a: ['href', 'title', 'rel'], th: ['align'], td: ['align'], input: ['type', 'checked', 'disabled'], ol: ['start'], code: ['class'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed'],
  allowedClasses: { code: [/^language-[\w-]+$/] },
  transformTags: {
    a: (tag, attribs) => ({ tagName: tag, attribs: { ...attribs, rel: 'noopener noreferrer nofollow' } }),
    input: (tag, attribs) => (attribs.type === 'checkbox' ? { tagName: tag, attribs: { type: 'checkbox', disabled: 'disabled', ...(attribs.checked !== undefined ? { checked: 'checked' } : {}) } } : { tagName: 'span', attribs: {} }),
  },
};

const STYLE = `
:root{color-scheme:light dark}
body{margin:0;padding:16px;font:16px/1.65 sans-serif;word-break:keep-all;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.3}
pre{overflow:auto;padding:12px;border-radius:8px;background:rgba(127,127,127,.15)}
code{font-family:monospace;font-size:.92em}
blockquote{margin:0;padding-left:12px;border-left:3px solid rgba(127,127,127,.5)}
table{border-collapse:collapse;display:block;overflow:auto}
th,td{border:1px solid rgba(127,127,127,.4);padding:6px 10px;overflow-wrap:normal;word-break:keep-all}
a{color:inherit}
`;

// 웹 페이지는 모양을 살린다. 실행되는 것·바깥 요청·폼은 남기지 않고 그림은 문서에 든 것만 둔다.
const PAGE: sanitizeHtml.IOptions = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'style', 'header', 'footer', 'main', 'section', 'article', 'nav', 'aside', 'details', 'summary'],
  allowedAttributes: { '*': ['class', 'id', 'style', 'align', 'colspan', 'rowspan'], a: ['href', 'title', 'rel'], img: ['src', 'alt', 'width', 'height'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['data'] },
  allowProtocolRelative: false,
  allowVulnerableTags: true,
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed', 'title'],
  transformTags: { a: (tag, attribs) => ({ tagName: tag, attribs: { ...attribs, rel: 'noopener noreferrer nofollow' } }) },
};

const META_CSP = RENDER_CSP.replace("; frame-ancestors 'none'", '');

/** 피클이 만든 웹 페이지 → 정화한 HTML 문서. */
export function renderPage(html: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${META_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${sanitizeHtml(html, PAGE)}</body></html>`;
}

/** md → 정화한 HTML 문서. 실행되는 것·외부로 나가는 요청은 남기지 않는다. */
export function renderMarkdown(md: string): string {
  const body = sanitizeHtml(marked.parse(md, { async: false }), SANITIZE);
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${STYLE}</style></head><body>${body}</body></html>`;
}
