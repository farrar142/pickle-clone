import { devShopOptionsFromEnv, startDevShop } from './dev/devShop.js';

const o = devShopOptionsFromEnv(process.env);
if (!o.ok) {
  console.error(o.reason);
  process.exit(1);
}

await startDevShop(o.options);
const { host, port, siteHost, payHost, otherHost } = o.options;
console.log(`가짜 가게: ${host}:${port} (가게 ${siteHost ?? '-'} · 결제 대행 ${payHost ?? '-'} · 다른 가게 ${otherHost ?? '-'})`);
// 컨테이너의 PID 1 이면 SIGTERM 을 직접 받아야 바로 내려간다.
process.on('SIGTERM', () => process.exit(0));
