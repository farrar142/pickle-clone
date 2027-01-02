// 50개씩 보이고 「더 보기」로 잇는 목록(명세 24). `?show=` 가 지금까지 보이는 수라, 더 본 화면도 한 번의 조회다.
import { html, type Html } from '../html.js';

export const PAGE_SIZE = 50;

/** 주소의 `show`. 이 값보다 하나 많이(`show + 1`) 읽어 [moreList] 에 넘긴다. */
export function shownOf(query: Record<string, string | undefined>): number {
  const n = Number(query.show);
  return Number.isInteger(n) && n > PAGE_SIZE ? Math.min(n, 1_000_000) : PAGE_SIZE;
}

export function moreList<T>(o: { rows: T[]; show: number; item: (row: T) => Html; href: (show: number) => string }): Html {
  if (o.rows.length === 0) return html`<p class="s">아직 없어요</p>`;
  // 더 본 화면은 새로 붙은 첫 줄로 간다.
  const first = o.show > PAGE_SIZE ? o.show - PAGE_SIZE : -1;
  return html`<ul class="list">${o.rows.slice(0, o.show).map((row, i) => html`<li${i === first ? html` id="more"` : ''}>${o.item(row)}</li>`)}</ul>${
    o.rows.length > o.show ? html`<p><a class="b" href="${o.href(o.show + PAGE_SIZE)}#more">더 보기</a></p>` : ''
  }`;
}
