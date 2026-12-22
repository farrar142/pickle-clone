/** 저장해 둔 로그인 상태를 그 도메인으로 처음 갈 때 되살린다(셋째 조각 명세 §9). */
import { registrableDomain, type VaultComputer } from '@pickle/computer';
import { VaultError, type LoginStateStore } from '@pickle/vault';

/** `VaultComputer.onBeforeNavigate` 에 거는 훅. 컴퓨터 하나에서 도메인마다 한 번만 불러온다. 실패해도 로그아웃 상태로 이어 간다. */
export function loginStateLoader(d: { store: LoginStateStore; vault: VaultComputer; userId: string; title: string }): (url: string) => Promise<void> {
  const loads = new Map<string, Promise<void>>();
  let saved: Promise<string[]> | undefined;
  const load = async (domain: string): Promise<void> => {
    try {
      if (!(await (saved ??= d.store.domains(d.userId))).includes(domain)) return;
      const context = [...`${await d.vault.redact(d.title)} · ${domain}`].slice(0, 256).join('');
      const state = await d.store.load({ userId: d.userId, domain, context });
      if (state) await d.vault.importLoginState(state);
    } catch (e) {
      // 오류 글에는 쿠키가 들어 있을 수 있다.
      console.error('[worker] 로그인 상태 불러오기 실패', { userId: d.userId, domain, code: e instanceof VaultError ? e.code : (e as Error).name });
    }
  };
  return (url) => {
    const domain = registrableDomain(new URL(url).hostname);
    let loading = loads.get(domain);
    if (!loading) loads.set(domain, (loading = load(domain)));
    return loading;
  };
}
