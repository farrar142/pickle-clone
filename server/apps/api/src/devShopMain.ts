import { devShopOptionsFromEnv, startDevShop } from './devShop.js';

const o = devShopOptionsFromEnv(process.env);
if (!o.ok) {
  console.error(o.reason);
  process.exit(1);
}

await startDevShop(o.options);
console.log(`가짜 가게: ${o.options.host}:${o.options.port}`);
// 컨테이너의 PID 1 이면 SIGTERM 을 직접 받아야 바로 내려간다.
process.on('SIGTERM', () => process.exit(0));
