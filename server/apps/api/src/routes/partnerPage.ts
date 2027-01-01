// 업체의 파트너 등록 신청 화면(한·영·일). 스크립트 없이 폼 하나다.
import type { FastifyReply } from 'fastify';
import { PARTNER_KINDS, type PartnerKind } from '@pickle/protocol';

type Lang = 'ko' | 'en' | 'ja';
interface Words {
  title: string;
  name: string;
  kind: string;
  kinds: Record<PartnerKind, string>;
  method: string;
  browser: string;
  mcp: string;
  url: string;
  description: string;
  contact: string;
  submit: string;
  done: string;
  invalid: string;
  full: string;
}

const WORDS: Record<Lang, Words> = {
  ko: {
    title: '파트너 등록 신청',
    name: '서비스 이름',
    kind: '종류',
    kinds: { travel: '여행', gift: '선물', business: '사업', proxy: '대리', consult: '상담', signature: '서명' },
    method: '방식',
    browser: '브라우저',
    mcp: 'MCP + OAuth',
    url: '주소(https)',
    description: '소개',
    contact: '연락받을 곳',
    submit: '신청',
    done: '신청을 받았어요. 승인되면 목록에 올라요.',
    invalid: '모든 칸을 채우고 https 주소를 적어 주세요.',
    full: '지금은 신청을 받을 수 없어요.',
  },
  en: {
    title: 'Partner application',
    name: 'Service name',
    kind: 'Category',
    kinds: { travel: 'Travel', gift: 'Gifts', business: 'Business', proxy: 'Errands', consult: 'Consultation', signature: 'Signature' },
    method: 'Method',
    browser: 'Browser',
    mcp: 'MCP + OAuth',
    url: 'Address (https)',
    description: 'About',
    contact: 'Contact',
    submit: 'Apply',
    done: 'We received your application. It is listed once approved.',
    invalid: 'Fill in every field and use an https address.',
    full: 'Applications are not being accepted right now.',
  },
  ja: {
    title: 'パートナー登録申請',
    name: 'サービス名',
    kind: '種類',
    kinds: { travel: '旅行', gift: 'ギフト', business: '事業', proxy: '代行', consult: '相談', signature: '署名' },
    method: '方式',
    browser: 'ブラウザ',
    mcp: 'MCP + OAuth',
    url: 'アドレス(https)',
    description: '紹介',
    contact: '連絡先',
    submit: '申請',
    done: '申請を受け付けました。承認されると一覧に載ります。',
    invalid: 'すべての欄を入力し、https のアドレスを指定してください。',
    full: '現在は申請を受け付けていません。',
  },
};

/** `?lang=` 이나 `Accept-Language` 의 앞 두 글자. 모르면 한국어. */
const langOf = (asked: string | undefined): Lang => {
  const head = asked?.slice(0, 2).toLowerCase();
  return head === 'en' || head === 'ja' ? head : 'ko';
};

export function applyPage(reply: FastifyReply, status: number, asked: string | undefined, state?: 'done' | 'invalid' | 'full') {
  const lang = langOf(asked);
  const w = WORDS[lang];
  const input = (name: string, label: string, max: number, type = 'text') => `<p><label>${label} <input name="${name}" type="${type}" maxlength="${max}" required></label></p>`;
  const select = (name: string, label: string, options: [string, string][]) => `<p><label>${label} <select name="${name}">${options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label></p>`;
  const form = [
    input('name', w.name, 40),
    select('kind', w.kind, PARTNER_KINDS.map((k) => [k, w.kinds[k]])),
    select('method', w.method, [['browser', w.browser], ['mcp', w.mcp]]),
    input('url', w.url, 300, 'url'),
    input('description', w.description, 500),
    input('contact', w.contact, 100),
    `<button>${w.submit}</button>`,
  ].join('');
  const body = state === 'done' ? `<p>${w.done}</p>` : `${state ? `<p>${w[state]}</p>` : ''}<form method="post" action="/partners/apply?lang=${lang}">${form}</form>`;
  return reply
    .code(status)
    .headers({ 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff' })
    .type('text/html; charset=utf-8')
    .send(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${w.title}</title><h1>${w.title}</h1>${body}`);
}
