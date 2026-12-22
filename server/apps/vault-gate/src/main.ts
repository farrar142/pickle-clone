import { loadGateConfig } from './config.js';
import { createCallerServer, createLogStoreRelay } from './gate.js';

const config = loadGateConfig();
const servers = [createCallerServer(config).listen(config.port), createLogStoreRelay(config).listen(config.logPort)];
console.log(`[vault-gate] 시작 — 호출 ${config.port}, 기록 중계 ${config.logPort}`);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    void Promise.all(servers.map((server) => new Promise((done) => server.close(done)))).then(() => process.exit(0));
  });
}
