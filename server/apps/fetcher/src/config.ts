export interface FetcherConfig {
  port: number;
  allowHosts: ReadonlySet<string>;
}

export function loadConfig(env: NodeJS.ProcessEnv): FetcherConfig {
  const port = Number(env.FETCHER_PORT || 8095);
  if (!Number.isInteger(port) || port < 1) throw new Error('FETCHER_PORT 는 양의 정수여야 한다');
  const allowHosts = new Set((env.FETCH_ALLOW_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (allowHosts.size > 0 && env.DEV_FETCH_ALLOW !== '1') throw new Error('FETCH_ALLOW_HOSTS 는 DEV_FETCH_ALLOW=1 인 개발·스테이징에서만 쓴다');
  return { port, allowHosts };
}
