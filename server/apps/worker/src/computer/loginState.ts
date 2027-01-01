/** 로그인 상태를 작업 사이에 남긴다(셋째 조각 명세 §9·§12). 그 도메인으로 처음 갈 때 되살리고, 컴퓨터를 내리기 직전에 남긴다. */
import { registrableDomain, type VaultComputer } from '@pickle/computer';
import { vaultItems, vaultKeys, type Db } from '@pickle/db';
import { sameServiceSites, VaultError, watchLoginStateRevocations, type CounterStore, type LoginStateStore } from '@pickle/vault';
import { and, eq } from 'drizzle-orm';
import { contextText } from '../purchase/vaultFill.js';

const codeOf = (e: unknown): string => (e instanceof VaultError ? e.code : (e as Error).name);
// 오류 글에는 쿠키가 들어 있을 수 있어 종류만 적는다.
const warn = (what: string, userId: string, domain: string | null, e: unknown): void => console.error(`[worker] 로그인 상태 ${what} 실패`, { userId, ...(domain ? { domain } : {}), code: codeOf(e) });

export interface LoginStateDeps {
  store: LoginStateStore;
  vault: VaultComputer;
  db: Db;
  redis: CounterStore;
  userId: string;
  title: string;
  now?: () => Date;
  /** 불러오기가 이 시간을 넘기면 로그아웃 상태로 이동을 보낸다. */
  loadTimeoutMs?: number;
  /** 그 도메인의 상태를 남겼다. */
  onSaved?: (domain: string) => Promise<void>;
  /** 저장해 둔 상태를 넣었다(02 의 `acted`·`touched` 판정). */
  onRestore?: () => void;
  /** false 면 남겨 둔 것을 되살리지 않는다. 남기기는 한다. */
  restore?: boolean;
}

export type SaveStep = 'allowed' | 'export' | 'vault_store' | 'object_put' | 'row_put' | 'recheck';

export interface ComputerLoginState {
  /**
   * 컴퓨터를 내리기 직전에 부른다. 던지지 않는다. 부른 쪽이 `signal` 로 놓아 주면 그 뒤에는 저장해 둔 것을 덮지 않는다.
   * `onStep` 에는 지금 들어가는 자리의 고정 이름을 알린다.
   */
  save(o?: { signal?: AbortSignal; onStep?: (at: SaveStep) => void }): Promise<void>;
}

const covered = (site: string): string[] => [site, ...sameServiceSites(site)];

/** 컴퓨터 하나에 건다. 도메인마다 한 번만 불러오고, 실패해도 로그아웃 상태로 이어 간다. */
export async function keepLoginState(d: LoginStateDeps): Promise<ComputerLoginState> {
  const revokedSinceOpen = await watchLoginStateRevocations(d.redis, d.userId);
  const loads = new Map<string, Promise<void>>();
  /** 불러오지 못한 도메인: 로그아웃한 채의 것으로 남겨 둔 것을 덮지 않는다. */
  const failed = new Set<string>();
  let saved: Promise<string[]> | undefined;
  const loginSites = async (): Promise<string[]> =>
    (await d.db.select({ site: vaultItems.site }).from(vaultItems).where(and(eq(vaultItems.userId, d.userId), eq(vaultItems.kind, 'login')))).map((i) => i.site!);
  /** 사용자가 어느 가게인지 알게, 등록 도메인이 아니라 그 도메인에 저장해 둔 가게 주소를 적는다. */
  const contextOf = async (domain: string, did: string): Promise<string> => {
    const [first, ...rest] = (await loginSites()).filter((site) => covered(site).some((s) => registrableDomain(s) === domain)).sort();
    const where = first === undefined ? domain : rest.length === 0 ? first : `${first} 외 ${rest.length}곳`;
    return contextText(d.vault.redactRemembered(d.title, domain), `${where} 로그인 상태를 ${did}`);
  };

  const load = async (domain: string, late: AbortSignal): Promise<void> => {
    if (d.restore === false) return;
    try {
      if (!(await (saved ??= d.store.domains(d.userId))).includes(domain)) return;
      const state = await d.store.load({ userId: d.userId, domain, context: await contextOf(domain, '되살림') });
      if (!state || late.aborted) return;
      await d.vault.importLoginState(state);
      d.onRestore?.();
    } catch (e) {
      if (late.aborted) return;
      failed.add(domain);
      warn('불러오기', d.userId, domain, e);
    }
  };
  /** 이동이 멈춘 채 기다리므로, 끝나지 않는 불러오기는 놓아 준다. */
  const loadWithin = async (domain: string): Promise<void> => {
    const late = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const gaveUp = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late.abort();
        failed.add(domain);
        warn('불러오기', d.userId, domain, new DOMException('', 'TimeoutError'));
        resolve();
      }, d.loadTimeoutMs ?? 10_000);
    });
    await Promise.race([load(domain, late.signal), gaveUp]).finally(() => clearTimeout(timer));
  };
  d.vault.onBeforeNavigate((url) => {
    const domain = registrableDomain(new URL(url).hostname);
    let loading = loads.get(domain);
    if (!loading) loads.set(domain, (loading = loadWithin(domain)));
    return loading;
  });

  /** 지금 남겨도 되는 도메인과 키: 로그인 항목과 접근이 살아 있고, 연 뒤에 지울 일이 없었다. */
  const allowed = async (domains: string[]): Promise<{ keyId: string; domains: string[] } | null> => {
    const [key] = await d.db.select().from(vaultKeys).where(eq(vaultKeys.userId, d.userId));
    if (!key?.accessUntil || key.accessUntil <= (d.now?.() ?? new Date())) return null;
    // 같은 서비스의 나라별 사이트에도 그 로그인을 넣으므로 그곳의 상태도 남긴다.
    const mine = new Set((await loginSites()).flatMap(covered).map(registrableDomain));
    const revoked = await revokedSinceOpen();
    return { keyId: key.keyId, domains: domains.filter((domain) => mine.has(domain) && !revoked(domain)) };
  };

  const saveOne = async (domain: string, state: Parameters<LoginStateStore['save']>[0]['state'], { signal, onStep }: Parameters<ComputerLoginState['save']>[0] & object): Promise<void> => {
    onStep?.('allowed');
    const still = await allowed([domain]);
    if (!still?.domains.length) return;
    const context = await contextOf(domain, '남김');
    signal?.throwIfAborted();
    await d.store.save({ userId: d.userId, keyId: still.keyId, domain, state, context, signal, onStep });
    // 저장하는 사이에 끄거나 지웠으면 거둔다.
    onStep?.('recheck');
    if ((await revokedSinceOpen())(domain)) await d.store.delete({ userId: d.userId, domain });
    else await d.onSaved?.(domain);
  };

  return {
    async save(o = {}) {
      try {
        // 간 적 없는 도메인의 쿠키(다른 사이트가 끌어온 것)로는 남겨 둔 것을 덮지 않는다.
        const visited = [...loads.keys()].filter((domain) => !failed.has(domain));
        if (visited.length === 0) return;
        o.onStep?.('allowed');
        const now = await allowed(visited);
        if (!now?.domains.length) return;
        o.onStep?.('export');
        for (const { domain, state } of await d.vault.exportLoginState(now.domains)) {
          // 놓아 준 뒤의 것은 부른 쪽이 이미 남겼다.
          await saveOne(domain, state, o).catch((e: unknown) => void (o.signal?.aborted || warn('저장', d.userId, domain, e)));
        }
      } catch (e) {
        if (!o.signal?.aborted) warn('저장', d.userId, null, e);
      }
    },
  };
}

/** 접근이 만료된 사용자의 로그인 상태를 지운다(worker 의 1분 정리). */
export async function sweepLoginStates(d: { db: Db; store: LoginStateStore; now?: () => Date }): Promise<void> {
  const users = await d.store.users();
  if (users.length === 0) return;
  const alive = new Set(
    (await d.db.select({ userId: vaultKeys.userId, until: vaultKeys.accessUntil }).from(vaultKeys))
      .filter((k) => k.until && k.until > (d.now?.() ?? new Date()))
      .map((k) => k.userId),
  );
  for (const userId of users.filter((u) => !alive.has(u))) {
    await d.store.delete({ userId }).catch((e: unknown) => warn('지우기', userId, null, e));
  }
}
