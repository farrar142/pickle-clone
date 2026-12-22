export interface GateConfig {
  apiToken: string;
  workerToken: string;
  nodeUrl: URL;
  logStoreUrl: URL;
  port: number;
  logPort: number;
}

/** 빠지거나 겹치는 토큰이 있으면 뜨지 않는다. 오류 글에는 키 이름만 싣는다. */
export function loadGateConfig(env: NodeJS.ProcessEnv = process.env): GateConfig {
  const required = (key: string): string => {
    const value = env[key];
    if (!value) throw new Error(`${key} 가 없다`);
    return value;
  };
  const apiToken = required('VAULT_GATE_API_TOKEN');
  const workerToken = required('VAULT_GATE_WORKER_TOKEN');
  if (apiToken === workerToken) throw new Error('VAULT_GATE_API_TOKEN 과 VAULT_GATE_WORKER_TOKEN 은 달라야 한다');
  return {
    apiToken,
    workerToken,
    nodeUrl: new URL(env.VAULT_NODE_URL || 'http://vault-node:8080'),
    logStoreUrl: new URL(env.VAULT_LOG_STORE_URL || 'http://minio:9000'),
    port: Number(env.VAULT_GATE_PORT || 8090),
    logPort: Number(env.VAULT_GATE_LOG_PORT || 9000),
  };
}
