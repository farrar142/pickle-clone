// 배포의 env 로 어댑터를 만든다. 다른 구현으로 바꿀 때는 여기만 바꾼다.
import { EnclaveNodeVault } from './enclave.js';
import { VAULT_ENV } from './env.js';
import type { VaultNodeApproval } from './record.js';
import { MinioUseLogReader } from './useLog.js';

const need = (env: NodeJS.ProcessEnv, key: string): string => {
  const value = env[key];
  if (!value) throw new Error(`환경 변수 ${key} 가 비어 있다`);
  return value;
};

/** `VAULT_GATE_URL` 이 없으면 `null`(비밀 도구·화면이 꺼진 배포). URL 만 있고 토큰이 없으면 던진다. */
export function secretVaultFromEnv(role: 'api' | 'worker', env: NodeJS.ProcessEnv = process.env): EnclaveNodeVault | null {
  const url = env[VAULT_ENV.gateUrl];
  if (!url) return null;
  const authorizeOpen = authorizePairs(env.DEV_AUTHORIZE_OPEN);
  const approval = role === 'api' ? nodeApproval(env[VAULT_ENV.nodeApproval]) : undefined;
  return new EnclaveNodeVault({
    url,
    token: need(env, role === 'api' ? VAULT_ENV.gateApiToken : VAULT_ENV.gateWorkerToken),
    ...(authorizeOpen.length ? { authorizeOpen } : {}),
    ...(approval ? { approval } : {}),
  });
}

function nodeApproval(text: string | undefined): VaultNodeApproval | undefined {
  if (!text) return undefined;
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    read = null;
  }
  if (!isObject(read) || !isObject(read.proof) || !isObject(read.operator_signature)) throw new Error(`환경 변수 ${VAULT_ENV.nodeApproval} 의 꼴이 다르다`);
  return { proof: read.proof, operator_signature: read.operator_signature };
}

/** 시험·스테이징의 가짜 제공사: `노드가 부르는 https 출처=폰이 여는 출처` 를 쉼표로. */
const authorizePairs = (text = ''): Array<[string, string]> =>
  text.split(',').flatMap((pair) => {
    const [defined, open] = pair.split('=').map((part) => part.trim());
    return defined && open ? [[defined, open] as [string, string]] : [];
  });

/** api 만 쓴다. `VAULT_GATE_URL` 이 없으면 `null`. */
export function useLogReaderFromEnv(env: NodeJS.ProcessEnv = process.env): MinioUseLogReader | null {
  if (!env[VAULT_ENV.gateUrl]) return null;
  return new MinioUseLogReader({
    endpoint: need(env, 'MINIO_ENDPOINT'),
    accessKey: need(env, VAULT_ENV.logReadAccessKey),
    secretKey: need(env, VAULT_ENV.logReadSecretKey),
    logName: need(env, VAULT_ENV.logName),
  });
}
