import { LIVE_ENV } from '@pickle/protocol';

export interface LiveConfig {
  /** WebSocket 의 `Origin` 이 이것이어야 한다. */
  publicOrigin: string;
  internalToken: string;
  apiUrl: string;
  redisUrl: string;
  /** 작업 네트워크 대역(launcher 와 같은 값). 거기서 온 연결은 받지 않는다. */
  taskPool: string;
}

/** DB 자격·모델 키·보관함 키는 읽지 않는다. */
export function loadConfig(env: Record<string, string | undefined>): LiveConfig {
  const need = (key: string): string => {
    const v = env[key];
    if (!v) throw new Error(`${key} 가 없다`);
    return v;
  };
  return {
    publicOrigin: new URL(need(LIVE_ENV.publicUrl)).origin,
    internalToken: need(LIVE_ENV.internalToken),
    apiUrl: need(LIVE_ENV.apiUrl).replace(/\/+$/, ''),
    redisUrl: need(LIVE_ENV.redisUrl),
    taskPool: env.COMPUTER_NETWORK_SUBNET_POOL || '10.240.0.0/16',
  };
}
