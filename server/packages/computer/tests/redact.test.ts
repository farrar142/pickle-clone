import { describe, expect, it } from 'vitest';
import { MASK, Redactor } from '../src/redact.js';
import { isLoopbackAddress, isSiteHost, siteOf, squash, underSite } from '../src/site.js';
import { localTargets } from '../src/guard.js';

const none = { live: [], domain: null };
// 누가 봐도 가짜인 값
const LONG = 'fake pw&<1>"';
const CARD = '4111111111111111';

describe('Redactor(명세 §6)', () => {
  it('지금 칸의 값을 바꾼다. 짧으면 앞뒤가 글자·숫자가 아닐 때만', () => {
    const r = new Redactor();
    expect(r.redact(`값 ${LONG} 끝`, { live: [LONG], domain: null })).toBe(`값 ${MASK} 끝`);
    expect(r.redact('qqq 를 넣었다 aqqqb', { live: ['qqq'], domain: null })).toBe(`${MASK} 를 넣었다 aqqqb`);
  });

  it('카드 끝 네 자리는 마지막 칸의 값이어도 칸 값 자리에서만 가린다', () => {
    const r = new Redactor();
    r.show('4242');
    expect(r.redact('- textbox [ref=e3]: 4242\n- text: 카드 끝 4242', { live: ['4242', '9876'], domain: null })).toBe(`- textbox [ref=e3]: ${MASK}\n- text: 카드 끝 4242`);
    expect(r.redact('앞 칸 9876', { live: ['4242', '9876'], domain: null })).toBe(`앞 칸 ${MASK}`);
  });

  it('나뉜 칸의 한 글자는 접근성 트리의 칸 값 자리에서만 바꾼다', () => {
    const out = new Redactor().redact('- textbox [ref=e3]: "7"\n- textbox "코드" [active] [ref=e4]: 7\n- text: 7 일', { live: ['7'], domain: null });
    expect(out).toBe(`- textbox [ref=e3]: ${MASK}\n- textbox "코드" [active] [ref=e4]: ${MASK}\n- text: 7 일`);
  });

  it('푼 값(8자 이상)은 어느 페이지에서든 원문·URL·base64·HTML·JSON 꼴을 바꾼다', () => {
    const r = new Redactor();
    r.addSecret(LONG, ['shop.example']);
    const forms = [
      LONG,
      encodeURIComponent(LONG),
      new URLSearchParams({ v: LONG }).toString().slice(2),
      Buffer.from(LONG).toString('base64'),
      Buffer.from(LONG).toString('base64url'),
      'fake pw&amp;&lt;1&gt;&quot;',
      JSON.stringify(LONG).slice(1, -1),
    ];
    for (const form of forms) expect(r.redact(`[${form}]`, none), form).toBe(`[${MASK}]`);
  });

  it('8자 미만의 푼 값은 채운 사이트에서만 바꾼다', () => {
    const r = new Redactor();
    r.addSecret('999', ['shop.example', 'pay.example']);
    expect(r.redact('cvc 999 확인 1999', { live: [], domain: 'pay.example' })).toBe(`cvc ${MASK} 확인 1999`);
    expect(r.redact('cvc 999', { live: [], domain: 'evil.example' })).toBe('cvc 999');
    expect(r.redact('cvc 999', none)).toBe('cvc 999');
  });

  it('Luhn 이 맞는 13~19자리는 늘 끝 네 자리만 남긴다', () => {
    const r = new Redactor();
    const masked = `${MASK} 1111`;
    expect(r.redact(`카드 ${CARD}.`, none)).toBe(`카드 ${masked}.`);
    expect(r.redact('4111 1111 1111 1111', none)).toBe(masked);
    expect(r.redact('4111-1111-1111-1111 08 29', none)).toBe(`${masked} 08 29`);
    expect(r.redact('주문 2 4111 1111 1111 1111', none)).toBe(`주문 2 ${masked}`);
    expect(r.redact('4111111111111112 / 010-1234-5678', none)).toBe('4111111111111112 / 010-1234-5678');
  });
});

describe('사이트 규칙(명세 §5)', () => {
  it('IP·공개 접미사·한 라벨은 사이트가 아니다', () => {
    for (const h of ['127.0.0.1', '[::1]', 'co.kr', 'github.io', 'localhost']) expect(isSiteHost(h), h).toBe(false);
    for (const h of ['shop.example', 'a.shop.co.kr', 'me.github.io']) expect(isSiteHost(h), h).toBe(true);
  });

  it('https 만, 허용 호스트의 http 는 https origin 으로 말한다', () => {
    expect(siteOf('https://shop.example:8443/a')).toEqual({ origin: 'https://shop.example:8443', host: 'shop.example' });
    for (const u of ['http://shop.example/', 'data:text/html,x', 'blob:https://shop.example/1', 'about:blank', 'https://192.0.2.1/']) expect(siteOf(u), u).toBeNull();
    expect(siteOf('http://shop.example/', ['shop.example'])?.origin).toBe('https://shop.example');
  });

  it('하위 도메인만 같은 사이트다. 이어진 같은 호스트는 하나', () => {
    expect(underSite('login.shop.example', ['shop.example'])).toBe(true);
    expect(underSite('evilshop.example', ['shop.example'])).toBe(false);
    expect(squash(['a.x', 'a.x', 'b.x', 'a.x'])).toEqual(['a.x', 'b.x', 'a.x']);
  });

  it('컨테이너 자신을 가리키는 주소를 안다', async () => {
    for (const a of ['127.1.2.3', '0.0.0.0', '169.254.169.254', '::1', '::', '::ffff:7f00:1', 'fe80::1']) expect(isLoopbackAddress(a), a).toBe(true);
    for (const a of ['192.0.2.1', '203.0.113.5', '2001:db8::1']) expect(isLoopbackAddress(a), a).toBe(false);
    const blocked = localTargets({ ownHosts: ['198.51.100.7'] });
    for (const u of ['http://localhost:10001/', 'http://api.localhost/', 'http://2130706433/', 'ws://[::1]:9222/', 'http://198.51.100.7:10001/']) expect(await blocked(u), u).toBe(true);
    expect(await blocked('https://198.51.100.8/')).toBe(false);
    expect(await blocked('data:text/plain,x')).toBe(false);
  });
});
