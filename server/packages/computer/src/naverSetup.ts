// 네이버 메일 설정 스크립트(명세 21 §10). 모델 없이 정해진 단계만 밟고, 화면이 다르면 `mismatch` 로 멈춘다.
// 앱 비밀번호는 돌려주는 값 말고는 어디에도 남기지 않는다: 브라우저 오류에는 화면 글이 실릴 수 있어 밖으로 내지 않는다.
// 아래 칸 이름은 가짜 설정 페이지에 맞춘 것이다. 실제 화면은 실제 계정으로 확인한 뒤에 켠다(`NAVER_SETUP_ENABLED`).
import type { Locator, Page } from 'playwright-core';

export interface NaverSetupUrls {
  /** IMAP/SMTP 사용 설정이 있는 메일 설정 화면. */
  mailSettingsUrl: string;
  /** 2단계 인증과 애플리케이션 비밀번호가 있는 보안 설정 화면. */
  securityUrl: string;
}

/** `needs_user`: 로그인·휴대폰 승인·비밀번호 재입력은 사용자가 한다. */
export type SetupStop = 'needs_user' | 'mismatch';

export interface NaverSetup {
  /** IMAP/SMTP 를 켜고 로그인한 계정의 메일 주소를 읽는다. 못 읽으면 `email` 은 null. */
  enableMail(): Promise<{ email: string | null } | SetupStop>;
  twoFactor(): Promise<'on' | 'off' | SetupStop>;
  /** `pressing` 은 「생성하기」를 누르기 바로 전에 부른다. 부른 뒤의 실패는 비밀번호가 만들어졌을 수 있다. */
  createAppPassword(name: string, pressing: () => Promise<void>): Promise<{ password: string } | SetupStop>;
  /** 값이 보이는 화면을 닫는다. */
  leave(): Promise<void>;
}

const EMAIL = /[a-z0-9][a-z0-9._-]*@naver\.com/i;

/** 모델의 브라우저 도구가 열지 않는 화면: 애플리케이션 비밀번호가 보이는 보안 설정. 퍼센트 인코딩과 겹친 `/` 는 풀고 본다. */
export function isNaverSecurityPage(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  const path = u.pathname.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).replace(/[/\\]+/g, '/');
  return u.hostname.replace(/\.$/, '') === 'nid.naver.com' && path.toLowerCase().includes('/user2/help');
}

/** 보안 설정 화면 대신 모델에게 돌려주는 글. */
export const NAVER_SETTINGS_TEXT = '네이버 애플리케이션 비밀번호 화면은 도구로 열지 않는다. 연결 화면의 「피클에게 설정 맡기기」로 안내한다.';

export function naverSetup(page: () => Page, urls: NaverSetupUrls, timeoutMs = 15_000): NaverSetup {
  /** 기다리던 칸과 비밀번호 칸 가운데 먼저 나온 것으로 가른다. */
  const reach = async (expected: Locator): Promise<'ok' | SetupStop> => {
    const password = page().locator('input[type=password]');
    await expected.or(password).first().waitFor({ state: 'visible', timeout: timeoutMs }).catch(() => {});
    if (await password.first().isVisible()) return 'needs_user';
    return (await expected.first().isVisible()) ? 'ok' : 'mismatch';
  };
  const safely = async <T>(step: () => Promise<T>): Promise<T | 'mismatch'> => {
    try {
      return await step();
    } catch {
      return 'mismatch';
    }
  };
  const open = async (url: string): Promise<void> => void (await page().goto(url, { waitUntil: 'domcontentloaded' }));

  return {
    enableMail: () =>
      safely(async () => {
        await open(urls.mailSettingsUrl);
        const section = page().getByRole('group', { name: /IMAP\/SMTP/ });
        const state = await reach(section);
        if (state !== 'ok') return state;
        await section.getByRole('radio', { name: '사용함', exact: true }).check({ timeout: timeoutMs });
        await page().getByRole('button', { name: '저장', exact: true }).click({ timeout: timeoutMs });
        await page().getByRole('status').filter({ hasText: '저장' }).first().waitFor({ state: 'visible', timeout: timeoutMs });
        // 로그인한 계정을 보이는 자리에서만 읽는다. 본문의 다른 주소는 받은 사람·보낸 사람일 수 있다.
        const account = page().getByLabel('로그인한 계정', { exact: true });
        const text = (await account.first().isVisible()) ? await account.first().innerText({ timeout: timeoutMs }) : '';
        return { email: EMAIL.exec(text)?.[0].toLowerCase() ?? null };
      }),
    twoFactor: () =>
      safely(async () => {
        await open(urls.securityUrl);
        const section = page().getByRole('group', { name: '2단계 인증' });
        const state = await reach(section);
        if (state !== 'ok') return state;
        const text = (await section.innerText({ timeout: timeoutMs })).replace(/\s+/g, '');
        if (/사용안함|설정안됨|미사용/.test(text)) return 'off';
        return /사용중|설정됨/.test(text) ? 'on' : 'mismatch';
      }),
    createAppPassword: (name, pressing) =>
      safely(async () => {
        await open(urls.securityUrl);
        const section = page().getByRole('group', { name: '애플리케이션 비밀번호' });
        const state = await reach(section);
        if (state !== 'ok') return state;
        await section.getByRole('textbox').first().fill(name, { timeout: timeoutMs });
        const button = section.getByRole('button', { name: '생성하기', exact: true });
        await button.waitFor({ state: 'visible', timeout: timeoutMs });
        await pressing();
        await button.click({ timeout: timeoutMs });
        const shown = page().getByLabel('생성된 비밀번호', { exact: true });
        const made = await reach(shown);
        if (made !== 'ok') return made;
        const password = (await shown.innerText({ timeout: timeoutMs })).replace(/\s+/g, '');
        return /^[A-Za-z0-9]{8,32}$/.test(password) ? { password } : ('mismatch' as const);
      }),
    leave: async () => void (await page().goto('about:blank').catch(() => {})),
  };
}
