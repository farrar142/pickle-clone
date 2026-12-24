import { lookup } from 'node:dns/promises';
import { loadConfig } from './config.js';
import { fetchPage, TIMEOUT_MS, type FetchDeps } from './fetchPage.js';
import { HostRate } from './rate.js';
import { createFetcherServer } from './server.js';
import { nodeTransport } from './transport.js';

const config = loadConfig(process.env);
const deps: FetchDeps = {
  resolve: async (hostname) => (await lookup(hostname, { all: true })).map((a) => a.address),
  transport: nodeTransport,
  rate: new HostRate(Date.now),
  deadline: () => AbortSignal.timeout(TIMEOUT_MS),
  now: Date.now,
  allowHosts: config.allowHosts,
};
const server = createFetcherServer({ fetch: (request) => fetchPage(request, deps), log: (line) => console.log(line), now: Date.now });
server.listen(config.port, '0.0.0.0', () => console.log(`fetcher :${config.port}`));

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close();
    process.exit(0);
  });
}
