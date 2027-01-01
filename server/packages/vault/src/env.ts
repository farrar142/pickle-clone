/** 명세 §14 의 env 이름. 값은 배포가 서비스별 env 파일에 적는다. */
export const VAULT_ENV = {
  /** api·worker. 없으면 비밀 도구·화면이 꺼진 채 돈다. */
  gateUrl: 'VAULT_GATE_URL',
  /** api. 봉인 실행 환경 노드의 확인 자료 `{"proof":…,"operator_signature":…}`. 없으면 붙이지 않는다 */
  nodeApproval: 'VAULT_NODE_APPROVAL',
  /** api·vault-gate */
  gateApiToken: 'VAULT_GATE_API_TOKEN',
  /** worker·vault-gate */
  gateWorkerToken: 'VAULT_GATE_WORKER_TOKEN',
  /** api. vault-node 의 `CREDENTIAL_ENCLAVE_LOG_NAME` 과 같은 값 */
  logName: 'VAULT_LOG_NAME',
  /** api: 해시 버킷 읽기 전용 계정 */
  logReadAccessKey: 'VAULT_LOG_READ_ACCESS_KEY',
  logReadSecretKey: 'VAULT_LOG_READ_SECRET_KEY',
  /** 스테이징만. 운영 compose 에 있으면 CI 가 실패한다. */
  allowHttpHosts: 'VAULT_ALLOW_HTTP_HOSTS',
} as const;
