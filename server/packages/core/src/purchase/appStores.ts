import { createSign, sign } from 'node:crypto';
import type { TicketKind } from '@pickle/protocol';
import { parseServiceAccount, type ServiceAccount } from '../notify/push.js';
import type { AppTicketStore, StorePurchase, StoreReceipt } from './ticketStore.js';

const TIMEOUT_MS = 10_000;
/** 환불 목록을 넘겨 보는 쪽 수. 한 쪽에 천 건이다. */
const VOIDED_PAGES = 10;

type Products = Record<TicketKind, string>;
type Obj = Record<string, unknown>;

const b64u = (value: string) => Buffer.from(value).toString('base64url');
const obj = (value: unknown): Obj => (typeof value === 'object' && value !== null ? (value as Obj) : {});
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const kindOf = (products: Products, productId: unknown): TicketKind | null => (productId === products.full ? 'full' : productId === products.half ? 'half' : null);
const jsonOf = (base64: string): Obj => {
  try {
    return obj(JSON.parse(Buffer.from(base64, 'base64').toString('utf8')));
  } catch {
    return {};
  }
};

export interface PlayStoreOptions {
  packageName: string;
  account: ServiceAccount;
  products: Products;
  fetchFn?: typeof fetch;
  now?: () => number;
}

/** Google Play 의 일회성 상품(Android Publisher API v3). */
export class PlayTicketStore implements AppTicketStore {
  readonly platform = 'android';
  private token: { value: string; expiresAt: number } | null = null;
  constructor(private readonly o: PlayStoreOptions) {}

  productOf(kind: TicketKind): string {
    return this.o.products[kind];
  }

  private async accessToken(): Promise<string> {
    const now = (this.o.now ?? Date.now)();
    if (this.token && this.token.expiresAt - 60_000 > now) return this.token.value;
    const uri = this.o.account.token_uri ?? 'https://oauth2.googleapis.com/token';
    const iat = Math.floor(now / 1000);
    const input = `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify({ iss: this.o.account.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: uri, iat, exp: iat + 3600 }))}`;
    const signature = createSign('RSA-SHA256').update(input).sign(this.o.account.private_key).toString('base64url');
    const res = await (this.o.fetchFn ?? fetch)(uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${input}.${signature}` }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`play_token_failed ${res.status}`);
    const got = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: got.access_token, expiresAt: now + got.expires_in * 1000 };
    return got.access_token;
  }

  /** 스토어가 그런 것이 없다고 하면 null. */
  private async get(path: string): Promise<Obj | null> {
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(this.o.packageName)}/purchases/${path}`;
    const res = await (this.o.fetchFn ?? fetch)(url, { headers: { authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if ([400, 404, 410].includes(res.status)) return null;
    if (!res.ok) throw new Error(`play_check_failed ${res.status}`);
    return obj(await res.json());
  }

  async check({ receipt, productId, voided }: StoreReceipt): Promise<StorePurchase | null> {
    if (voided) return (await this.isVoided(receipt)) ? { store: 'play', ref: receipt, orderId: null, kind: null, state: 'refunded' } : null;
    const kind = kindOf(this.o.products, productId);
    if (!kind) return null;
    const got = await this.get(`products/${encodeURIComponent(productId!)}/tokens/${encodeURIComponent(receipt)}`);
    if (!got) return null;
    if (typeof got.productId === 'string' && got.productId !== productId) return null;
    // 0 결제됨, 1 취소됨, 2 결제 대기.
    const state = got.purchaseState === 0 ? 'paid' : got.purchaseState === 1 ? 'refunded' : 'pending';
    return { store: 'play', ref: receipt, orderId: text(got.obfuscatedExternalAccountId), kind, state };
  }

  async acknowledge({ receipt, productId }: StoreReceipt): Promise<void> {
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(this.o.packageName)}/purchases/products/${encodeURIComponent(productId ?? '')}/tokens/${encodeURIComponent(receipt)}:acknowledge`;
    const res = await (this.o.fetchFn ?? fetch)(url, { method: 'POST', headers: { authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`play_ack_failed ${res.status}`);
  }

  private async isVoided(token: string): Promise<boolean> {
    let page: string | null = null;
    for (let i = 0; i < VOIDED_PAGES; i += 1) {
      const got: Obj | null = await this.get(`voidedpurchases?maxResults=1000${page ? `&token=${encodeURIComponent(page)}` : ''}`);
      const rows = Array.isArray(got?.voidedPurchases) ? (got.voidedPurchases as unknown[]) : [];
      if (rows.some((row) => obj(row).purchaseToken === token)) return true;
      page = text(obj(got?.tokenPagination).nextPageToken);
      if (!page) break;
    }
    return false;
  }

  /** 실시간 개발자 알림(Pub/Sub push). */
  notified(body: unknown): StoreReceipt[] | null {
    const data = text(obj(obj(body).message).data);
    if (!data) return null;
    const note = jsonOf(data);
    if (note.packageName !== this.o.packageName) return null;
    const bought = obj(note.oneTimeProductNotification);
    const gone = obj(note.voidedPurchaseNotification);
    const out: StoreReceipt[] = [];
    if (text(bought.purchaseToken)) out.push({ receipt: text(bought.purchaseToken)!, productId: text(bought.sku) ?? '' });
    if (text(gone.purchaseToken)) out.push({ receipt: text(gone.purchaseToken)!, voided: true });
    return out;
  }
}

export interface AppStoreOptions {
  keyId: string;
  issuerId: string;
  /** App Store Connect 에서 받은 PKCS#8 PEM. */
  privateKey: string;
  bundleId: string;
  products: Products;
  sandbox?: boolean;
  fetchFn?: typeof fetch;
  now?: () => number;
}

/** 스토어가 서명한 글(JWS)의 내용. Apple 에 직접 물어 받은 것과, 다시 물을 거래 id 를 꺼내는 데만 쓴다. */
const claimsOf = (jws: unknown): Obj => (typeof jws === 'string' ? jsonOf(jws.split('.')[1] ?? '') : {});

/** App Store Server API. */
export class AppStoreTicketStore implements AppTicketStore {
  readonly platform = 'ios';
  constructor(private readonly o: AppStoreOptions) {}

  productOf(kind: TicketKind): string {
    return this.o.products[kind];
  }

  private jwt(): string {
    const iat = Math.floor((this.o.now ?? Date.now)() / 1000);
    const input = `${b64u(JSON.stringify({ alg: 'ES256', kid: this.o.keyId, typ: 'JWT' }))}.${b64u(JSON.stringify({ iss: this.o.issuerId, iat, exp: iat + 1200, aud: 'appstoreconnect-v1', bid: this.o.bundleId }))}`;
    return `${input}.${sign('sha256', Buffer.from(input), { key: this.o.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  }

  async check({ receipt }: StoreReceipt): Promise<StorePurchase | null> {
    if (!/^\d{1,32}$/.test(receipt)) return null;
    const host = this.o.sandbox ? 'api.storekit-sandbox.itunes.apple.com' : 'api.storekit.itunes.apple.com';
    const res = await (this.o.fetchFn ?? fetch)(`https://${host}/inApps/v1/transactions/${receipt}`, { headers: { authorization: `Bearer ${this.jwt()}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 400 || res.status === 404) return null;
    if (!res.ok) throw new Error(`appstore_check_failed ${res.status}`);
    const got = claimsOf(obj(await res.json()).signedTransactionInfo);
    const kind = kindOf(this.o.products, got.productId);
    if (!kind || got.bundleId !== this.o.bundleId) return null;
    return { store: 'appstore', ref: receipt, orderId: text(got.appAccountToken)?.toLowerCase() ?? null, kind, state: got.revocationDate ? 'refunded' : 'paid' };
  }

  /** App Store Server Notifications V2. */
  notified(body: unknown): StoreReceipt[] | null {
    const payload = text(obj(body).signedPayload);
    if (!payload) return null;
    const id = text(claimsOf(obj(claimsOf(payload).data).signedTransactionInfo).transactionId);
    return id ? [{ receipt: id }] : [];
  }
}

/** 환경 값으로 켠 스토어들. 값이 빠진 스토어는 없다. */
export function appStoresFromEnv(env: NodeJS.ProcessEnv): AppTicketStore[] {
  const value = (name: string) => env[name]?.trim() || null;
  const products = (prefix: string): Products => ({ full: value(`${prefix}_PRODUCT_FULL`) ?? 'ticket_full', half: value(`${prefix}_PRODUCT_HALF`) ?? 'ticket_half' });
  const out: AppTicketStore[] = [];
  const packageName = value('PLAY_BILLING_PACKAGE');
  const account = parseServiceAccount(env.PLAY_BILLING_SERVICE_ACCOUNT_JSON, 'PLAY_BILLING_SERVICE_ACCOUNT_JSON');
  if (packageName && account) out.push(new PlayTicketStore({ packageName, account, products: products('PLAY_BILLING') }));
  const [keyId, issuerId, privateKey, bundleId] = ['APPSTORE_KEY_ID', 'APPSTORE_ISSUER_ID', 'APPSTORE_PRIVATE_KEY', 'APPSTORE_BUNDLE_ID'].map(value);
  // 키는 한 줄로 적을 수 있게 줄바꿈을 `\n` 으로 받는다.
  if (keyId && issuerId && privateKey && bundleId) out.push(new AppStoreTicketStore({ keyId, issuerId, privateKey: privateKey.replaceAll('\\n', '\n'), bundleId, products: products('APPSTORE'), sandbox: value('APPSTORE_SANDBOX') === '1' }));
  return out;
}
