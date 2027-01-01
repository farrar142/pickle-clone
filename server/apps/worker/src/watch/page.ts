// 받은 페이지에서 비교할 글과 상품 구조화 데이터를 뽑는다(명세 11 §9 「무엇이 바뀌었는지」 1·2). 모델을 부르지 않는다.
import { createHash } from 'node:crypto';
import { Parser } from 'htmlparser2';

/** JSON-LD 상품에 적힌 값·재고. 적혀 있지 않은 것은 없다. */
export interface ProductData {
  price?: number;
  currency?: string;
  inStock?: boolean;
}

export interface Page {
  text: string;
  /** `<title>`. 바깥 글이라 가린 뒤에만 쓴다. 해시에는 넣지 않는다. */
  title?: string;
  product?: ProductData;
  /** 비밀번호 칸이 있다. 로그인 화면인지는 `looksLikeLogin` 이 본다. */
  passwordField: boolean;
}

/** 안의 글을 통째로 버리는 태그. */
const DROPPED = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'head', 'nav', 'aside']);
/** 본문 밖에서만 버린다(상품 이름이 본문의 `header` 에 있기도 하다). */
const FRAME = new Set(['header', 'footer']);
const AD = /(^|[\s_-])(ad|ads|adv|advert|advertisement|banner|sponsored)([\s_-]|$)/i;
/** 줄을 나누는 태그. */
const BLOCK = new Set(['p', 'div', 'li', 'tr', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'main', 'table', 'ul', 'ol', 'dt', 'dd', 'header', 'footer', 'form']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

export const normalizeText = (text: string): string =>
  text
    .normalize('NFKC')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');

export function readPage(body: string, contentType: string): Page {
  if (contentType !== 'text/html') return { text: normalizeText(body), passwordField: false };
  const out: string[] = [];
  const data: string[] = [];
  let passwordField = false;
  let inData = false;
  let title = '';
  let inTitle = false;
  let titled = false;
  /** 열린 태그마다 그 아래를 버리는가, 본문 안인가. */
  const open: { name: string; dropped: boolean; main: boolean }[] = [];
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'input' && attrs.type?.toLowerCase() === 'password') passwordField = true;
        if (name === 'script' && attrs.type?.toLowerCase() === 'application/ld+json') {
          inData = true;
          data.push('');
        }
        // 그림 안의 `title` 은 페이지 이름이 아니다.
        if (name === 'title' && !titled && !open.some((o) => o.name === 'svg')) inTitle = true;
        if (BLOCK.has(name)) out.push('\n');
        if (VOID.has(name)) return;
        const parent = open.at(-1);
        const main = (parent?.main ?? false) || name === 'main' || name === 'article';
        const ad = name !== 'body' && name !== 'html' && AD.test(`${attrs.class ?? ''} ${attrs.id ?? ''}`);
        open.push({ name, main, dropped: (parent?.dropped ?? false) || DROPPED.has(name) || (FRAME.has(name) && !main) || ad });
      },
      ontext(text) {
        if (inTitle) title += text;
        if (inData) data[data.length - 1] += text;
        else if (!open.at(-1)?.dropped) out.push(text);
      },
      onclosetag(name) {
        if (name === 'script') inData = false;
        if (name === 'title' && inTitle) {
          inTitle = false;
          titled = true;
        }
        if (BLOCK.has(name)) out.push('\n');
        if (!VOID.has(name)) open.pop();
      },
    },
    { decodeEntities: true },
  );
  parser.write(body);
  parser.end();
  const product = productOf(data);
  const name = normalizeText(title).replace(/\n/g, ' ');
  return { text: normalizeText(out.join('')), passwordField, ...(name ? { title: name } : {}), ...(product ? { product } : {}) };
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const typed = (node: Record<string, unknown>, ...names: string[]) => list(node['@type']).some((t) => names.includes(String(t)));

const amount = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d[\d,]*(\.\d+)?\s*$/.test(v) ? Number(v.replace(/,/g, '')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const stockOf = (availability: unknown): boolean | undefined => {
  const name = typeof availability === 'string' ? availability.replace(/^.*\//, '') : '';
  if (['InStock', 'LimitedAvailability', 'OnlineOnly'].includes(name)) return true;
  if (['OutOfStock', 'SoldOut', 'Discontinued'].includes(name)) return false;
  return undefined;
};

/** 상품이 꼭 하나일 때만 쓴다. 여럿(목록·추천)이면 어느 것인지 알 수 없어 읽는 모델에 맡긴다. */
function productOf(blocks: string[]): ProductData | undefined {
  const products: Record<string, unknown>[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (depth > 4) return;
    for (const item of list(value)) {
      const node = record(item);
      if (typed(node, 'Product', 'ProductGroup')) products.push(node);
      else {
        walk(node['@graph'], depth + 1);
        walk(node.mainEntity, depth + 1);
      }
    }
  };
  for (const block of blocks) {
    try {
      walk(JSON.parse(block), 0);
    } catch {
      // 깨진 JSON-LD 는 없는 것으로 본다.
    }
  }
  if (products.length !== 1) return undefined;
  const offers = list(products[0]!.offers).flatMap((o) => {
    const node = record(o);
    const inner = list(node.offers).map(record);
    return inner.length > 0 ? inner : [node];
  });
  if (offers.length === 0) return undefined;
  const stocks = offers.map((o) => stockOf(o.availability));
  const inStock = stocks.includes(true) ? true : stocks.every((s) => s === false) ? false : undefined;
  // 살 수 있는 것의 가장 낮은 값. 품절인 옵션의 값은 세지 않는다.
  const buyable = offers.filter((_, i) => inStock !== true || stocks[i] === true);
  const priced = buyable.map((o) => ({ price: amount(o.price ?? o.lowPrice), currency: typeof o.priceCurrency === 'string' ? o.priceCurrency.toUpperCase() : undefined }));
  const prices = priced.flatMap((p) => (p.price !== undefined && p.currency ? [p as { price: number; currency: string }] : []));
  const oneCurrency = new Set(prices.map((p) => p.currency)).size === 1;
  const data: ProductData = {
    ...(oneCurrency ? { price: Math.min(...prices.map((p) => p.price)), currency: prices[0]!.currency } : {}),
    ...(inStock !== undefined ? { inStock } : {}),
  };
  return Object.keys(data).length > 0 ? data : undefined;
}

/** 같으면 모델을 부르지 않는다. 화면 글이 그대로여도 구조화 데이터가 바뀌면 다르다. */
export const pageHash = (page: Page): string => createHash('sha256').update(JSON.stringify([page.text, page.product ?? null])).digest('hex');

const LOGIN_PATH = /(^|[/._-])(login|log-in|signin|sign-in|nidlogin)([/._-]|$)/i;
/** 로그인 창을 숨겨 둔 보통 페이지와 가르는 글 길이. */
const LOGIN_TEXT_MAX = 1_500;

/** 로그인 칸이 있다면 그것이 화면의 일인 페이지. */
export const loginLike = (page: Page, finalUrl: string): boolean => LOGIN_PATH.test(URL.parse(finalUrl)?.pathname ?? '') || page.text.length < LOGIN_TEXT_MAX;

/** 사람인지 확인하라는 화면. 풀지 않고 알린다. */
const CHALLENGE = /cf-chl-|<title>\s*Just a moment/i;
/** 보통 페이지의 로그인·구독 칸에도 붙는 것. 글이 짧아 확인이 화면의 일일 때만 센다. */
const HUMAN_CHECK =
  /class\s*=\s*["'][^"']{0,100}(?<![\w-])(g-recaptcha|h-captcha|cf-turnstile)(?![\w-])|자동\s?입력\s?방지|로봇이\s?아닙니다|보안\s?문자를|verify (that )?you(’|'| a)re (a )?human|are you a robot|ロボットではありません|画像認証/i;
export const asksHuman = (html: string): boolean => CHALLENGE.test(html) || (HUMAN_CHECK.test(html) && readPage(html, 'text/html').text.length < LOGIN_TEXT_MAX);

export function looksLikeLogin(page: Page, finalUrl: string): boolean {
  return page.passwordField && loginLike(page, finalUrl);
}
