/** 채팅에 보내는 화면 사진에서 카드 번호·비밀번호·인증번호가 보이는 칸을 가린다(명세 21 §16.18). */
import type { Page } from 'playwright-core';

export interface MaskCandidate {
  tag: string;
  type: string;
  autocomplete: string;
  /** 칸의 이름·라벨과 바로 앞 칸의 글. */
  hint: string;
  /** 보이는 글이나 입력한 값. */
  text: string;
  /** 여러 칸으로 나눠 받는 묶음의 이름·라벨. */
  group?: string;
}

const SECRET_NAME = /passw|card[\s_-]?(no|num)|cc[\s_-]?(num|csc|exp)|cvc|cvv|\botp\b|one[\s_-]?time|pin[\s_-]?(no|code|num)|비밀\s*번호|인증\s*(번호|코드)|카드\s*번호|보안\s*코드|パスワード|暗証|認証(番号|コード)|カード番号/i;
const INLINE_SECRET = new RegExp(`(?:${SECRET_NAME.source})[^\\d]{0,12}\\d{3,}`, 'i');
const CARD_RUN = /(?:\d[ -]?){12,18}\d/g;

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

const hasCardNumber = (text: string): boolean => (text.match(CARD_RUN) ?? []).some((run) => luhn(run.replace(/\D/g, '')));

export function isSensitive(c: MaskCandidate): boolean {
  if (c.type === 'password') return true;
  if (/(^|\s)(cc-\S+|one-time-code|current-password|new-password)(\s|$)/.test(c.autocomplete)) return true;
  const field = c.tag === 'input' || c.tag === 'textarea' || c.tag === 'select';
  if (field && SECRET_NAME.test(c.hint)) return true;
  if (field && SECRET_NAME.test(c.group ?? '') && /^\d{1,8}$/.test(c.text)) return true;
  if (hasCardNumber(c.text) || INLINE_SECRET.test(c.text)) return true;
  return SECRET_NAME.test(c.hint) && /\d{3,}/.test(c.text);
}

const MARK = 'data-pickle-mask';
const INDEX = 'data-pickle-at';

// 페이지 안에서 도는 코드라 글로 둔다(DOM 타입이 이 패키지에 없다). 열린 그림자 뿌리까지 본다.
const ALL = `(root) => { const out = []; const walk = (r) => { for (const e of r.querySelectorAll('*')) { out.push(e); if (e.shadowRoot) walk(e.shadowRoot); } }; walk(root); return out; }`;

const COLLECT = `(() => {
  const all = (${ALL})(document);
  const found = [];
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, 300);
  // 여러 요소에 나눠 그린 번호는 형제 조각을 이어 본다.
  const joined = new Map();
  for (const e of all) {
    const parts = Array.from(e.children).filter((c) => /^[\\d\\s-]{1,6}$/.test(c.textContent || '') && /\\d/.test(c.textContent || ''));
    const run = parts.map((c) => c.textContent).join('').replace(/\\D/g, '');
    if (parts.length >= 2 && run.length >= 13 && run.length <= 19) for (const c of parts) joined.set(c, run);
  }
  all.forEach((e, i) => {
    const tag = e.tagName.toLowerCase();
    const field = tag === 'input' || tag === 'textarea' || tag === 'select';
    let own = '';
    if (field) own = e.value || '';
    else {
      for (const n of e.childNodes) if (n.nodeType === 3) own += n.textContent;
      // 숫자를 여러 조각으로 나눠 그린 짧은 칸은 통째로 본다.
      const whole = e.textContent || '';
      if (e.children.length && whole.length <= 80) own = whole;
    }
    if (joined.has(e)) own = joined.get(e);
    if (!clean(own) && !field) return;
    const before = e.previousElementSibling || (e.parentElement && e.parentElement.previousElementSibling);
    const hint = [e.getAttribute('name'), e.id, e.getAttribute('placeholder'), e.getAttribute('aria-label'), ...Array.from(e.labels || [], (l) => l.textContent), before && (before.textContent || '').length <= 40 ? before.textContent : ''];
    let group = '';
    const box = field && e.parentElement;
    const peers = box ? Array.from(box.querySelectorAll('input')) : [];
    if (peers.length >= 2 && peers.length <= 6) {
      const prev = box.previousElementSibling;
      group = clean([prev && (prev.textContent || '').length <= 40 ? prev.textContent : '', ...peers.flatMap((p) => [p.getAttribute('name'), p.getAttribute('aria-label'), ...Array.from(p.labels || [], (l) => l.textContent)])].filter(Boolean).join(' '));
    }
    e.setAttribute('${INDEX}', String(i));
    found.push({ i, tag, type: field ? (e.type || '') : '', autocomplete: (e.getAttribute('autocomplete') || '').toLowerCase(), hint: clean(hint.filter(Boolean).join(' ')), text: clean(own), group });
  });
  return found;
})()`;

const APPLY = `(chosen) => {
  for (const e of (${ALL})(document)) {
    const i = e.getAttribute('${INDEX}');
    if (i === null) continue;
    e.removeAttribute('${INDEX}');
    if (chosen.includes(Number(i))) e.setAttribute('${MARK}', '');
  }
}`;

const CLEAR = `(() => { for (const e of (${ALL})(document)) { e.removeAttribute('${MARK}'); e.removeAttribute('${INDEX}'); } })()`;

/**
 * 가릴 칸을 검게 덮어 찍는다. 글을 읽지 못하는 프레임이 하나라도 있으면 찍지 않는다(던진다).
 * `secret` 은 이 작업이 넣은 비밀 값이 글에 섞였는지 보는 것이다.
 */
export async function maskedScreenshot(page: Page, secret: (text: string) => Promise<boolean>): Promise<Uint8Array> {
  const frames = page.frames().filter((f) => f.url() !== '');
  try {
    for (const frame of frames) {
      const found = (await frame.evaluate(COLLECT)) as Array<MaskCandidate & { i: number }>;
      const chosen: number[] = [];
      for (const c of found) if (isSensitive(c) || (await secret(c.text))) chosen.push(c.i);
      await frame.evaluate(`(${APPLY})(${JSON.stringify(chosen)})`);
    }
    return await page.screenshot({ type: 'png', mask: frames.map((f) => f.locator(`[${MARK}]`)), maskColor: '#000000' });
  } finally {
    await Promise.all(frames.map((f) => f.evaluate(CLEAR).catch(() => {})));
  }
}
