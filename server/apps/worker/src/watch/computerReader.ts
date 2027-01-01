// 작업 컴퓨터로 페이지를 연다(명세 11 §9·§10). 모델 없이 열고 읽고 닫으며, 누르고 적는 것은 로그인 칸뿐이다.
// `computer` 큐의 확인 job 안(`inside`)에서만 열고, 밖에서 부르면 `NeedsComputer` 로 그 큐에 넘긴다.
import { AsyncLocalStorage } from 'node:async_hooks';
import { isNaverSecurityPage, LauncherError, registrableDomain, TIMED_OUT, within, type LoginScreen, type PageProbe, type VaultComputer } from '@pickle/computer';
import { loginBlocks, vaultItems, type Db } from '@pickle/db';
import { siteCover, type LoginStateStore } from '@pickle/vault';
import { and, eq, lt } from 'drizzle-orm';
import { NeedsComputer, type AutomationRow } from '@pickle/core/base/automationContract.js';
import type { ComputerProvider, ComputerSession } from '../computer/computer.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { keepLoginState, type ComputerLoginState } from '../computer/loginState.js';
import { vaultFill } from '../purchase/vaultFill.js';
import { accessState } from '@pickle/core/purchase/vaultInput.js';
import { loginLike, readPage } from './page.js';
import type { PageRead, PageReader } from './pageReader.js';

/** 확인 한 번의 한도. */
export const CHECK_LIMIT_MS = 90_000;

export interface ComputerContext {
  computer: ComputerProvider;
  loginStates?: LoginStateStore;
  /** 사용자의 일이 컴퓨터 줄에 섰다: 그만두고 내린다. */
  userBusy(): Promise<boolean>;
  limitMs?: number;
  /** 컴퓨터를 열어 봤으면 true 가 된다(하루 몫 1번). 비켜 준 것은 세지 않는다. */
  used?: boolean;
}

const hostOf = (url: string): string => new URL(url).hostname;
const domainOf = (url: string): string => registrableDomain(hostOf(url));

/** 그 사이트에 저장한 로그인. 없으면 같은 서비스의 다른 나라 사이트에 저장한 것. */
export const loginsFor = async (db: Db, userId: string, host: string) => {
  const items = await db.select().from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'login')));
  const covering = (cover: 'own' | 'peer') => items.filter((i) => i.site && siteCover(i.site, host) === cover);
  const own = covering('own');
  return own.length > 0 ? own : covering('peer');
};

/**
 * 컴퓨터가 열 주소. 지켜보기는 `https` 주소만 만드는데 스테이징의 가짜 가게에는 인증서가 없어, fetcher 와 같은 값
 * (`DEV_FETCH_ALLOW=1` 의 `FETCH_ALLOW_HOSTS`)에 적힌 호스트만 `http` 로 연다. 로그인 값을 넣는 데에는 `VAULT_ALLOW_HTTP_HOSTS` 도 있어야 한다.
 */
export function opened(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const fake = env.DEV_FETCH_ALLOW === '1' ? (env.FETCH_ALLOW_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()) : [];
  const u = new URL(url);
  if (u.protocol !== 'https:' || !fake.includes(u.host)) return url;
  u.protocol = 'http:';
  return u.href;
}

type Failure = Extract<PageRead, { ok: false }>;
const SKIPPED: Failure = { ok: false, skipped: true };
const WAIT: Failure = { ok: false, waiting: 'access' };
const pause = (reason: 'login' | 'code'): Failure => ({ ok: false, pause: reason });

interface Visit {
  deps: FeatureDeps;
  ctx: ComputerContext;
  automation: AutomationRow;
  url: string;
  probe: PageProbe;
  vault: VaultComputer | undefined;
  opened: boolean;
  loggedIn: boolean;
  /** 로그인·인증 화면을 만났다. */
  met: boolean;
}

/** 지금 화면이 로그인하거나 인증을 받아야 지나가는 화면이면 그 모양. */
async function gate(v: Visit): Promise<{ read: { url: string; html: string }; screen: LoginScreen }> {
  const read = await v.probe.read();
  const screen = await v.probe.loginScreen();
  // 로그인 칸이 곁에 있을 뿐인 보통 페이지는 그대로 읽는다.
  return { read, screen: screen.kind !== 'none' && loginLike(readPage(read.html, 'text/html'), read.url) ? screen : { kind: 'none' } };
}

/** 프레임과 맨 위 문서가 모두 적은 주소의 등록 도메인인가. */
async function onSite(v: Visit): Promise<string | null> {
  const site = await v.vault!.currentSite().catch(() => null);
  const domain = domainOf(v.url);
  return site && registrableDomain(site.host) === domain && registrableDomain(site.topHost) === domain ? site.host : null;
}

/** 저장한 로그인으로 꼭 한 번 다시 로그인한다. 성공하면 null. */
async function relogin(v: Visit, first: LoginScreen): Promise<Failure | null> {
  const { deps, automation } = v;
  const { db } = deps;
  const { userId } = automation;
  if (first.kind === 'challenge') return pause('code');
  if (v.loggedIn) return pause('login');
  if (await v.ctx.userBusy()) return SKIPPED;
  if (!deps.vault || !v.vault) return WAIT;
  const host = await onSite(v);
  if (!host) return pause('login');
  const items = await loginsFor(db, userId, host);
  if (items.length !== 1) return pause('login');
  const item = items[0]!;
  const mine = and(eq(loginBlocks.userId, userId), eq(loginBlocks.itemId, item.id));
  // 저장한 로그인이 바뀐 뒤면 한 번 더 해 본다.
  await db.delete(loginBlocks).where(and(mine, lt(loginBlocks.createdAt, item.updatedAt)));
  // 값을 풀기 전에 적는다: 도중에 죽어도 다시 넣지 않고, 같은 항목을 쓰는 다른 지켜보기도 시도하지 않는다.
  const claimed = await db.insert(loginBlocks).values({ userId, itemId: item.id, createdAt: deps.now() }).onConflictDoNothing().returning({ itemId: loginBlocks.itemId });
  if (claimed.length === 0) return pause('login');

  let screen: LoginScreen = first;
  if (screen.kind === 'username') {
    if (!item.username) return pause('login');
    await v.probe.typeUsername(screen.username, item.username);
    await v.probe.submit({ button: screen.submit, field: screen.username });
    screen = await v.probe.loginScreen();
    if (screen.kind === 'challenge') return pause('code');
    if (!(await onSite(v))) return pause('login');
  }
  if (screen.kind !== 'password') return pause('login');
  if (screen.username && item.username) await v.probe.typeUsername(screen.username, item.username);
  const filled = await vaultFill(
    { db, vault: deps.vault, computer: v.vault, userId, taskId: automation.id, title: automation.title, context: `자동화 「${automation.title}」 로그인` },
    { item: item.id, field: 'password', refs: [screen.password] },
  );
  if ('confirm' in filled) {
    // 확인을 받아야 하는 곳이라 아무것도 풀지 않았다. 채팅에서 확인한 뒤에는 다시 해 본다.
    await db.delete(loginBlocks).where(mine);
    return pause('login');
  }
  if (!filled.ok) return pause('login');
  await v.probe.submit({ button: screen.submit, field: screen.password });
  const after = await v.probe.loginScreen();
  if (after.kind === 'challenge') return pause('code');
  if (after.kind !== 'none') return pause('login');
  await v.probe.open(v.url);
  if ((await gate(v)).screen.kind !== 'none') return pause('login');
  await db.delete(loginBlocks).where(mine);
  v.loggedIn = true;
  return null;
}

/** 애플리케이션 비밀번호가 보이는 화면은 지켜보지 않는다. */
const refusedPage = (v: Visit, url: string): boolean => !!v.deps.connect?.naverSetup && isNaverSecurityPage(url);
const REFUSED: Failure = { ok: false, status: 403 };

async function load(v: Visit): Promise<PageRead> {
  if (await v.ctx.userBusy()) return SKIPPED;
  if (refusedPage(v, v.url)) return REFUSED;
  const { status } = v.opened ? await v.probe.reload() : await v.probe.open(v.url);
  v.opened = true;
  if (status !== null && status !== 401 && (status < 200 || status >= 300)) return { ok: false, status };
  const first = await gate(v);
  if (refusedPage(v, first.read.url)) return REFUSED;
  const { screen } = first;
  let { read } = first;
  // 저장한 로그인 상태는 적은 주소의 등록 도메인에서만 쓴다.
  if (domainOf(read.url) !== domainOf(v.url)) return pause('login');
  if (screen.kind !== 'none') {
    v.met = true;
    const failed = await relogin(v, screen);
    if (failed) return failed;
    ({ read } = await gate(v));
    if (refusedPage(v, read.url)) return REFUSED;
    if (domainOf(read.url) !== domainOf(v.url)) return pause('login');
  }
  return { ok: true, url: read.url, contentType: 'text/html', body: read.html };
}

/** 적은 주소의 등록 도메인으로 갈 때만 저장한 상태를 되살린다. */
function onlyDomain(vault: VaultComputer, domain: string): VaultComputer {
  return {
    onBeforeNavigate: (hook: (url: string) => Promise<void>) => vault.onBeforeNavigate((url) => (domainOf(url) === domain ? hook(url) : Promise.resolve())),
    importLoginState: (state) => vault.importLoginState(state),
    exportLoginState: (domains) => vault.exportLoginState(domains),
    redactRemembered: (text, d) => vault.redactRemembered(text, d),
  } as VaultComputer;
}

export interface ComputerReader extends PageReader {
  /** `computer` 큐의 확인 job 이 `run` 을 감싼다. */
  inside<T>(automationId: string, ctx: ComputerContext, run: () => Promise<T>): Promise<T>;
}

export function computerReader(): ComputerReader {
  // 「안」은 `inside` 로 감싼 그 호출 흐름에서만 참이다. 같은 자동화를 다른 흐름이 확인하면 밖이다.
  const running = new AsyncLocalStorage<{ automationId: string; ctx: ComputerContext }>();
  return {
    inside: (automationId, ctx, run) => running.run({ automationId, ctx }, run),

    async hasLogin(deps, { automation, url }) {
      return (await loginsFor(deps.db, automation.userId, hostOf(url))).length > 0;
    },

    async visit(deps, { automation, url, fresh }, use) {
      const here = running.getStore();
      const ctx = here?.automationId === automation.id ? here.ctx : undefined;
      if (!ctx) throw new NeedsComputer();
      const { userId, id: taskId } = automation;
      const only = (failure: Failure) => use(async () => failure);
      const saved = (await loginsFor(deps.db, userId, hostOf(url))).length > 0;
      // 접근이 꺼졌거나 만료됐으면 로그아웃한 화면을 견주지 않고 기다린다. 아무것도 풀지 않는다.
      if (saved && (!deps.vault || (await accessState(deps.db, deps.vault, userId, deps.now())) !== 'on')) return only(WAIT);
      let session: ComputerSession | null = null;
      try {
        await ctx.computer.cleanup?.({ taskId });
        try {
          session = await ctx.computer.open({ taskId, userId, busyWaitMs: 0 });
        } catch (e) {
          if (e instanceof LauncherError && e.code === 'busy') return await only(SKIPPED);
          throw e;
        }
        const probe = session.probe;
        if (!probe) throw new Error('이 컴퓨터로는 페이지를 볼 수 없다');
        const vault = session.vault;
        let keeping: ComputerLoginState | null = null;
        if (saved && ctx.loginStates && vault) {
          keeping = await keepLoginState({ store: ctx.loginStates, vault: onlyDomain(vault, domainOf(url)), db: deps.db, redis: deps.redis, userId, title: automation.title, now: deps.now, ...(fresh ? { restore: false } : {}) });
        }
        const v: Visit = { deps, ctx, automation, url: opened(url), probe, vault, opened: false, loggedIn: false, met: false };
        ctx.used = true;
        let good = false;
        const work = use(async () => {
          const loaded = await load(v);
          const read = v.met ? { ...loaded, login: true } : loaded;
          good = read.ok;
          if (!read.ok && 'skipped' in read && read.skipped) ctx.used = false;
          return read;
        });
        const result = await within(ctx.limitMs ?? CHECK_LIMIT_MS, work);
        if (result === TIMED_OUT) throw new Error('확인이 시간 안에 끝나지 않았다');
        // 로그아웃한 채의 것으로 남겨 둔 상태를 덮지 않게, 읽은 때만 남긴다.
        if (good) await keeping?.save();
        return result;
      } finally {
        await session?.close().catch((e) => console.error('[worker] 컴퓨터 내리기 실패', { automationId: taskId }, e));
      }
    },
  };
}

/** worker 하나에 하나. 지켜보기의 확인과 `computer` 큐의 job 이 함께 쓴다. */
export const pageReader: ComputerReader = computerReader();
