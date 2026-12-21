import { describe, expect, it } from 'vitest';
import { RENDER_CSP, renderMarkdown } from '../src/render.js';

describe('md 렌더·정화', () => {
  it('마크다운을 HTML 로 바꾼다', () => {
    const html = renderMarkdown('# 제목\n\n- 하나\n- 둘\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n**굵게** `코드`');
    expect(html).toContain('<h1>제목</h1>');
    expect(html).toContain('<li>하나</li>');
    expect(html).toContain('<table>');
    expect(html).toContain('<strong>굵게</strong>');
    expect(html).toContain('<code>코드</code>');
  });

  it('한국어는 어절 가운데서 줄이 바뀌지 않는다(keep-all), 넘치면 그래도 끊긴다(S10)', () => {
    const html = renderMarkdown('# 2027년 공휴일 항목별 설명과 유래');
    expect(html).toContain('word-break:keep-all');
    expect(html).toContain('overflow-wrap:anywhere');
    expect(html).not.toContain('break-word');
  });
  it('표 칸은 낱말 가운데서 갈리지 않고(anywhere 를 풀어 칸 최소 폭이 낱말 폭), 넘치면 표가 가로로 스크롤된다(S10 남은 부분)', () => {
    const html = renderMarkdown('| 이름 | 날짜 |\n|---|---|\n| 대체공휴일 | 3월 2일 |');
    expect(html).toMatch(/th,td\{[^}]*overflow-wrap:normal[^}]*word-break:keep-all/);
    expect(html).toMatch(/table\{[^}]*display:block[^}]*overflow:auto/);
  });
  it('취소선은 ~~ 두 개일 때만 그린다: 홑 물결 범위는 그대로(F14)', () => {
    const html = renderMarkdown('| 연휴 |\n|---|\n| 2/27~3/1(토~월) 3일 |\n\n10/9~10/11 연휴, 개천절(10/2~10/4)\n\n~~지움~~');
    expect(html).not.toMatch(/<del>[^~]*3\/1/);
    expect(html).toContain('2/27~3/1(토~월)');
    expect(html).toContain('10/9~10/11');
    expect(html.match(/<del>/g)).toHaveLength(1);
    expect(html).toContain('<del>지움</del>');
  });
  it('<script>·이벤트 속성·javascript: 링크를 지운다', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n<p onclick="x()" onmouseover="y()">hi</p>\n\n[눌러](javascript:alert(1))\n\n<a href="JaVaScRiPt:alert(1)" onclick="z()">b</a>');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain('alert(1)</');
    expect(html).not.toMatch(/\bon\w+=/i);
    expect(html).not.toMatch(/javascript:/i);
    expect(html).toContain('hi');
  });

  it('외부 리소스(이미지·iframe·link·style·object·form)를 지운다', () => {
    const html = renderMarkdown(
      '![x](https://evil.test/a.png)\n\n<img src="https://evil.test/b.png" onerror="x()">\n\n<iframe src="https://evil.test"></iframe>\n\n<link rel="stylesheet" href="https://evil.test/c.css">\n\n<style>@import url(https://evil.test/d.css)</style>\n\n<object data="https://evil.test/e"></object>\n\n<form action="https://evil.test"><input name="q"></form>',
    );
    const body = html.slice(html.indexOf('<body>'));
    expect(body).not.toMatch(/<(img|iframe|link|style|object|embed|form)\b/i);
    expect(body).not.toContain('evil.test/');
    expect(body).not.toContain('@import');
  });

  it('링크는 http(s)·mailto 만 남기고 rel 을 붙인다', () => {
    const html = renderMarkdown('[a](https://example.test/x) [m](mailto:a@b.test) [f](ftp://x.test) [d](data:text/html,hi)');
    expect(html).toContain('href="https://example.test/x"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('mailto:a@b.test');
    expect(html).not.toContain('ftp:');
    expect(html).not.toContain('data:text');
  });

  it('CSP 는 스크립트·외부 요청·프레임을 막는다', () => {
    expect(RENDER_CSP).toContain("default-src 'none'");
    expect(RENDER_CSP).not.toMatch(/script-src|connect-src|https?:/);
    expect(RENDER_CSP).toContain("frame-ancestors 'none'");
  });
});
