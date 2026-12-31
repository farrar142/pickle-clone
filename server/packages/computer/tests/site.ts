import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const page = (title: string, body: string) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

/** 로컬 고정 사이트: 홈(링크·입력·검색 폼)과 결과 페이지. */
export async function startSite(): Promise<{ origin: string; hits: string[]; stop(): Promise<void> }> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    hits.push(u.pathname + u.search);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (u.pathname === '/shop') {
      res.end(page('가게', `<h1>가게</h1><button onclick="window.open('/login')">로그인 창</button>`));
    } else if (u.pathname === '/press') {
      res.end(page('결제 화면', `<h2>주문서</h2><p>총 결제금액 12,000원</p><input autocomplete="cc-number">
        <div role="button" aria-label="감싼 것"><span>결제하기</span></div>
        <button><img alt="구매하기" src="data:,"></button>
        <form action="/press"><input name="q" aria-label="수량"><button>송금하기</button></form>
        <label><input type="radio" name="pay">카드 결제</label>
        <button disabled>비활성 결제</button>
        <button onclick="const s=Date.now();while(Date.now()-s<700);">느린 결제</button>
        <a href="/about">소개 보기</a><a href="/about" onclick="return false">담당 링크</a><a href="#top">맨 위</a>
        <form id="outer" action="/press"><input name="a" aria-label="메모"></form><button form="outer">밖의 결제</button>
        <form method="post" target="_blank" action="/press"><button>새 창 결제</button></form>`));
    } else if (u.pathname === '/refused') {
      res.statusCode = 403;
      res.end(page('접근 거부', '<p>접근할 수 없습니다</p>'));
    } else if (u.pathname === '/login') {
      res.end(page('로그인 창', '<button onclick="window.close()">마치기</button>'));
    } else if (u.pathname.startsWith('/key/')) {
      res.end(page('열쇠 fake-secret-value', '<input type="password" aria-label="열쇠" value="fake-secret-value">'));
    } else if (u.pathname === '/about') {
      res.end(page('소개 페이지', '<h1>소개</h1><p>피클 시험용 사이트입니다.</p>'));
    } else if (u.pathname === '/order') {
      res.end(page('주문', '<form action="/done"><button type="submit">주문하기</button></form>'));
    } else if (u.pathname === '/done') {
      res.end(page('주문 완료', '<p>주문이 끝났어요</p><dl><dt>주문 번호</dt><dd>P-1A2B3C4D</dd></dl>'));
    } else if (u.pathname === '/search') {
      res.end(page('검색 결과', `<h1>결과: ${u.searchParams.get('q') ?? ''}</h1>`));
    } else {
      res.end(
        page(
          '홈',
          '<h1>시험 사이트</h1><a href="/about">소개로 가기</a>' +
            '<form action="/search"><label>검색어 <input name="q" type="text"></label><button type="submit">찾기</button></form>',
        ),
      );
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, hits, stop: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }) };
}
