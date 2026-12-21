import { loadLauncherConfig } from './config.js';
import { DockerClient } from './docker.js';
import { buildLauncherApp } from './server.js';
import { LauncherService } from './service.js';

const config = loadLauncherConfig();
const service = new LauncherService({ docker: new DockerClient({ socketPath: config.dockerSocket }), config });
const app = buildLauncherApp(service);
await app.listen({ host: config.host, port: config.port });
console.log(`[launcher] 시작 — ${config.host}:${config.port}, 이미지 ${config.image.split('@')[0]}, 동시 ${config.maxConcurrent}개, 풀 ${config.subnetPool}`);

// 안전망: worker 가 못 지운 오래된 컴퓨터를 1분마다 지운다(worker 시작 정리는 별도).
const reaper = setInterval(() => void service.reapExpired().catch((e) => console.error('[launcher] 정리 실패', e)), 60_000);

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    clearInterval(reaper);
    void app.close().then(() => process.exit(0));
  });
}
