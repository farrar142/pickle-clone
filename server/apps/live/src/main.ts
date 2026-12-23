import { Redis } from 'ioredis';
import { httpLiveApi } from './api.js';
import { loadConfig } from './config.js';
import { Hub } from './hub.js';
import { nekoSignaling } from './neko.js';
import { createLiveServer, startupAddresses } from './server.js';
import { redisLiveStore } from './store.js';

const PORT = 8080;

const config = loadConfig(process.env);
// 전용 ACL 계정은 `INFO` 를 못 부른다.
const redis = new Redis(config.redisUrl, { enableReadyCheck: false, maxRetriesPerRequest: 1 });
redis.on('error', () => console.error('redis error'));
const store = redisLiveStore(redis);
const hub = new Hub({ api: httpLiveApi(config), signaling: nekoSignaling, store, log: (line) => console.log(line) });
await hub.start();
const server = createLiveServer({ hub, publicOrigin: config.publicOrigin, addresses: startupAddresses() });
server.listen(PORT, '0.0.0.0', () => console.log(`live :${PORT}`));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close();
    void hub.close().finally(() => {
      store.close();
      redis.disconnect();
      process.exit(0);
    });
  });
}
