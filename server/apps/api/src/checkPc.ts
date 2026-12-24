// 내 PC 를 켠 배포의 확인(명세 08 §17). `deploy/check-pc.sh` 가 api 컨테이너에서 부른다. 값·주소는 내보내지 않는다.
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { pcs, pendingMigrations, type Db } from '@pickle/db';
import { PC_REQUEST_CHANNEL, pcOnlineKey } from '@pickle/events';
import { WS_PATH } from '@pickle/pc-protocol';
import { pcWorkerCount } from '@pickle/queues';
import { isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';

export interface PcCheck {
  name: string;
  ok: boolean;
}

export interface CheckPcOptions {
  env: NodeJS.ProcessEnv;
  db: Db;
  redis: Redis;
  /** PC 프로그램이 붙는 서버 주소. 셀프 서버의 자체 서명 인증서도 받는다(아무것도 싣지 않는 요청이다). */
  baseUrl: string;
  workers?: (redis: Redis) => Promise<number>;
  timeoutMs?: number;
}

/** 로그인 없는 WebSocket 업그레이드의 답. 닿지 않으면 0. */
function upgradeStatus(baseUrl: string, timeoutMs: number): Promise<number> {
  return new Promise((resolve) => {
    try {
      const url = new URL(`${baseUrl.replace(/\/+$/, '')}${WS_PATH}`);
      const send = url.protocol === 'https:' ? https : http;
      const headers = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'cGlja2xlLWNoZWNrLXBjIQ==' };
      const req = send(url, { headers, rejectUnauthorized: false, timeout: timeoutMs }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('upgrade', (_res, socket) => {
        socket.destroy();
        resolve(101);
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(0));
      req.end();
    } catch {
      resolve(0);
    }
  });
}

const ids = (value: string | undefined): string[] => (value ?? '').split(',').map((id) => id.trim()).filter(Boolean);
const within = (list: string[], id: string) => list.includes('*') || list.includes(id);

/** 화면 다루기를 켠 사용자의 붙어 있는 PC 가 모두 화면을 지원한다고 알렸는지. */
async function connectedPcsSupportScreen(env: NodeJS.ProcessEnv, db: Db, redis: Redis): Promise<boolean> {
  const screenUsers = ids(env.PC_SCREEN_USER_IDS);
  if (!screenUsers.length) return true;
  const rows = await db.select({ id: pcs.id, userId: pcs.userId, screen: pcs.screen }).from(pcs).where(isNull(pcs.revokedAt));
  const behind = rows.filter((pc) => !pc.screen && within(screenUsers, pc.userId) && within(ids(env.PC_USER_IDS), pc.userId));
  return !behind.length || (await redis.exists(...behind.map((pc) => pcOnlineKey(pc.id)))) === 0;
}

export async function checkPc({ env, db, redis, baseUrl, workers = pcWorkerCount, timeoutMs = 10_000 }: CheckPcOptions): Promise<PcCheck[]> {
  const check = async (name: string, run: () => Promise<boolean> | boolean): Promise<PcCheck> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, timeoutMs, false)));
    // 오류의 글에는 접속 문자열이 섞일 수 있어 버린다.
    const ok = await Promise.race([Promise.resolve().then(run).catch(() => false), late]);
    clearTimeout(timer);
    return { name, ok };
  };
  return Promise.all([
    check('PC_USER_IDS 가 있다', () => ids(env.PC_USER_IDS).length > 0),
    // PC_USER_IDS 밖의 id 는 화면 다루기가 켜지지 않는다. '*' 는 '*' 안에만 있다.
    check('PC_SCREEN_USER_IDS 가 PC_USER_IDS 안에 있다', () => ids(env.PC_SCREEN_USER_IDS).every((id) => within(ids(env.PC_USER_IDS), id))),
    check('붙은 PC 프로그램이 화면 다루기를 지원한다', () => connectedPcsSupportScreen(env, db, redis)),
    check('worker 가 pc-task 큐를 돈다', async () => (await workers(redis)) > 0),
    check('마이그레이션이 적용됐다', async () => (await pendingMigrations(db)) === 0),
    // 꺼져 있으면 404, 프록시가 WebSocket 을 넘기지 않으면 401 이 아닌 답이 온다.
    check('로그인 없는 PC 접속(WebSocket)이 거절된다', async () => (await upgradeStatus(baseUrl, timeoutMs)) === 401),
    check('api 가 PC 요청 채널을 듣는다', async () => Number((await redis.pubsub('NUMSUB', PC_REQUEST_CHANNEL))[1]) > 0),
  ]);
}
