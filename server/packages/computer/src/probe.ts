// 코드가 페이지를 여는 확인(명세 11 §9·§10): 모델 없이 열고, 읽고, 로그인 칸만 누르고 적는다.
import type { ElementHandle, Frame, Page } from 'playwright-core';

/** 지금 화면이 무엇을 묻는가. `ref` 는 `VaultComputer.hold` 와 `PageProbe` 가 받는다. */
export type LoginScreen =
  | { kind: 'none' }
  | { kind: 'password'; username: string | null; password: string; submit: string | null }
  /** 아이디를 먼저 받는 두 화면 로그인의 첫 화면. */
  | { kind: 'username'; username: string; submit: string | null }
  /** 인증번호·휴대폰 승인·캡차. 아무것도 넣지 않는다. */
  | { kind: 'challenge' };

export interface PageProbe {
  open(url: string): Promise<{ status: number | null }>;
  reload(): Promise<{ status: number | null }>;
  /** 맨 위 문서의 주소와 HTML. 채운 비밀 값은 가린다. */
  read(): Promise<{ url: string; html: string }>;
  loginScreen(): Promise<LoginScreen>;
  /** 비밀이 아닌 칸(아이디)에 적는다. 이미 그 값이면 두지 않는다. */
  typeUsername(ref: string, text: string): Promise<void>;
  /** 단추를 누르거나(없으면 `field` 에서 Enter), 화면이 바뀌기를 기다린다. */
  submit(o: { button: string | null; field: string }): Promise<void>;
}

const CAPTCHA_FRAME = /(recaptcha|hcaptcha|turnstile|captcha|arkoselabs|funcaptcha)/i;
const CAPTCHA_FIELD = 'input[name*=captcha i], input[id*=captcha i], img[src*=captcha i], img[id*=captcha i], img[alt*=captcha i]';
const CHALLENGE_TEXT = /(자동\s*입력\s*방지|보안\s*문자|인증\s*번호|인증\s*코드|휴대(폰|전화)에서\s*(승인|확인)|2단계\s*인증|로봇이\s*아닙니다|verification code|two[- ]factor|approve (this|the) sign[- ]?in)/i;
const OTP_FIELD = 'input[autocomplete~="one-time-code"], input[name*=otp i], input[id*=otp i]';
const USERNAME_FIELD = 'input[autocomplete~=username], input[autocomplete~=email], input[type=email], input[type=text], input[type=tel], input:not([type])';
const USERNAME_HINT = /(user|login|email|mail|^id$|_id$|userid|아이디|이메일)/i;
const SUBMIT = 'button[type=submit], input[type=submit], input[type=image], button:not([type])';
const SUBMIT_TEXT = /^\s*(로그인|다음|계속|sign in|log in|next|continue)\s*$/i;

export interface ProbeOptions {
  page: () => Page;
  open(url: string): Promise<{ status: number | null }>;
  redact(text: string): Promise<string>;
  register(handle: ElementHandle): string;
  lookup(ref: string): ElementHandle | undefined;
  navigationTimeoutMs: number;
  /** 누른 뒤 화면이 바뀌기를 기다리는 한도(ms). */
  submitTimeoutMs?: number;
}

const loaded = (frame: Frame): boolean => frame.url() !== '';

export class BrowserProbe implements PageProbe {
  constructor(private readonly o: ProbeOptions) {}

  open(url: string): Promise<{ status: number | null }> {
    return this.o.open(url);
  }

  async reload(): Promise<{ status: number | null }> {
    const res = await this.o.page().reload({ waitUntil: 'domcontentloaded', timeout: this.o.navigationTimeoutMs });
    return { status: res?.status() ?? null };
  }

  async read(): Promise<{ url: string; html: string }> {
    const page = this.o.page();
    // 스크립트가 그리는 화면은 조용해질 때까지 한도 안에서 기다린다.
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    return { url: page.url(), html: await this.o.redact(await page.content()) };
  }

  async loginScreen(): Promise<LoginScreen> {
    const page = this.o.page();
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    const frames = page.frames().filter(loaded);
    if (frames.some((f) => f.parentFrame() && CAPTCHA_FRAME.test(f.url()))) {
      for (const f of frames.filter((x) => x.parentFrame() && CAPTCHA_FRAME.test(x.url()))) {
        // 숨은 채 점수만 매기는 것은 사용자에게 묻지 않는다.
        if (await (await f.frameElement()).isVisible()) return { kind: 'challenge' };
      }
    }
    for (const frame of frames) {
      if (await frame.locator(`${OTP_FIELD}, ${CAPTCHA_FIELD}`).filter({ visible: true }).count().catch(() => 0)) return { kind: 'challenge' };
    }
    for (const frame of frames) {
      const password = await this.first(frame, 'input[type=password]');
      if (!password) continue;
      return { kind: 'password', username: await this.usernameRef(frame, password), password: this.o.register(password), submit: await this.submitRef(frame, password) };
    }
    for (const frame of frames) {
      const text = await frame.locator('body').innerText().catch(() => '');
      const fields = await frame.locator('input:not([type=hidden])').filter({ visible: true }).count().catch(() => 0);
      if (fields > 0 && CHALLENGE_TEXT.test(text)) return { kind: 'challenge' };
      // 아이디 먼저: 아이디로 보이는 칸과 「로그인」·「다음」 단추가 같은 양식에 있어야 한다.
      for (const field of await frame.locator(USERNAME_FIELD).filter({ visible: true }).elementHandles()) {
        const named = await field.evaluate((e) => ['autocomplete', 'name', 'id', 'placeholder', 'aria-label'].map((a) => (e as unknown as { getAttribute(n: string): string | null }).getAttribute(a) ?? ''));
        const submit = named.some((v) => USERNAME_HINT.test(v)) ? await this.submitRef(frame, field, true) : null;
        if (submit) return { kind: 'username', username: this.o.register(field), submit };
      }
      if (CHALLENGE_TEXT.test(text) && /(승인|approve)/i.test(text)) return { kind: 'challenge' };
    }
    return { kind: 'none' };
  }

  async typeUsername(ref: string, text: string): Promise<void> {
    const field = this.handle(ref);
    if ((await field.inputValue()) !== text) await field.fill(text);
  }

  async submit({ button, field }: { button: string | null; field: string }): Promise<void> {
    const page = this.o.page();
    const input = this.handle(field);
    const timeout = this.o.submitTimeoutMs ?? 10_000;
    const moved = Promise.race([
      page.waitForEvent('framenavigated', { timeout }).then(() => {}),
      // 주소가 그대로인 로그인은 칸이 사라진다.
      input.waitForElementState('hidden', { timeout }),
    ]).catch(() => {});
    if (button) await this.handle(button).click();
    else await input.press('Enter');
    await moved;
    await page.waitForLoadState('domcontentloaded', { timeout: this.o.navigationTimeoutMs }).catch(() => {});
  }

  private handle(ref: string): ElementHandle {
    const found = this.o.lookup(ref);
    if (!found) throw new Error('unknown ref');
    return found;
  }

  private async first(frame: Frame, selector: string): Promise<ElementHandle | null> {
    const found = frame.locator(selector).filter({ visible: true });
    return (await found.count().catch(() => 0)) > 0 ? await found.first().elementHandle() : null;
  }

  /** 비밀번호 칸과 같은 양식(없으면 문서)에서 그 앞의 마지막 글 칸. */
  private async usernameRef(frame: Frame, password: ElementHandle): Promise<string | null> {
    const fields = await frame.locator(USERNAME_FIELD).filter({ visible: true }).elementHandles();
    let before: ElementHandle | null = null;
    for (const field of fields) {
      const fits = await password.evaluate((pw, other) => {
        const a = pw as unknown as { form: unknown; compareDocumentPosition(n: unknown): number };
        const b = other as unknown as { form: unknown };
        // 2 = 앞에 있다(DOCUMENT_POSITION_PRECEDING).
        return a.form === b.form && (a.compareDocumentPosition(b) & 2) !== 0;
      }, field);
      if (fits) before = field;
    }
    return before ? this.o.register(before) : null;
  }

  private async submitRef(frame: Frame, field: ElementHandle, strict = false): Promise<string | null> {
    const inForm = async (el: ElementHandle): Promise<boolean> => field.evaluate((a, b) => (a as unknown as { form: unknown }).form === (b as unknown as { form: unknown }).form, el);
    for (const button of await frame.locator(`${SUBMIT}, button, [role=button], a`).filter({ visible: true }).elementHandles()) {
      const { text, submits } = await button.evaluate((e, selector) => {
        const el = e as unknown as { innerText?: string; value?: string; matches(s: string): boolean };
        return { text: el.innerText || el.value || '', submits: el.matches(selector) };
      }, SUBMIT);
      if (!(await inForm(button)) && !(await button.evaluate((e) => !(e as unknown as { form?: unknown }).form))) continue;
      if (SUBMIT_TEXT.test(text) || (!strict && submits)) return this.o.register(button);
    }
    return null;
  }
}
