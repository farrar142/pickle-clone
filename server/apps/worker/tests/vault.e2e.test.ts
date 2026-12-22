// 로그인 e2e(#235): 키 생성 → 로그인 저장 → 가짜 사이트 로그인. 진짜 vault-node 를 띄운 때만 돈다(deploy/vault-node/test.sh).
import { execFileSync } from 'node:child_process';
import { Client } from 'minio';
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest';
import { EnclaveNodeVault, MinioUseLogReader } from '@pickle/vault';
import { listRequest, openLogBody, openSigned, unb64u, verifyLogName, logPrefix } from '@pickle/vault/testing';
import { DEV_SHOP_PASSWORD } from '../../api/src/devShopFixtures.js';
import { createDevice, type Device } from './vaultE2e.device.js';
import { createStack, LOOKALIKE_HOST, PLAIN_HTTP_HOST, SHOP_HOST, type Stack, type Step } from './vaultE2e.stack.js';

const env = process.env;
/** 누가 봐도 가짜인 값(가짜 가게의 시험 비밀번호). 저장·기록·로그·프레임·모델 입력 어디에도 없어야 한다. */
const PASSWORD = DEV_SHOP_PASSWORD;
const USERNAME = 'shopper@example.test';

// ── 대본 ──

/** 모델이 본 것에서 마지막으로 나온 요소의 ref. */
const ref = (request: string, role: 'textbox' | 'button', name: string): string => {
  const found = [...request.matchAll(new RegExp(`${role} [\\\\"]*${name}[\\\\"]*(?: \\[(?!ref=)[^\\]]*\\])* \\[ref=([a-z0-9]+)\\]`, 'g'))].at(-1)?.[1];
  if (!found) throw new Error(`접근성 트리에 ${role} 「${name}」 이 없다`);
  return found;
};
/** 시스템 프롬프트의 비밀 목록에 있는 저장한 로그인. */
const item = (request: string): string => {
  const found = /\[([0-9a-f-]{36})\] 로그인/.exec(request)?.[1];
  if (!found) throw new Error('비밀 목록에 로그인 항목이 없다');
  return found;
};
/** 직전 도구 결과에 이 말이 있어야 다음 차례로 간다. */
const after = (text: string, step: Step): Step => (request) => {
  if (!request.slice(request.lastIndexOf('"tool_result"')).includes(text)) throw new Error(`직전 결과에 「${text}」 이 없다`);
  return step(request);
};

let stack: Stack;
const url = (host: string) => `http://${host}:${stack.shopPort}/login`;
const open = (host: string): Step => () => ({ tool: 'browser_open', input: { url: url(host) } });
const read: Step = () => ({ tool: 'browser_read', input: {} });
const fill: Step = (r) => ({ tool: 'vault_fill', input: { refs: [ref(r, 'textbox', '비밀번호')], item: item(r), field: 'password' } });
const typeUser: Step = (r) => ({ tool: 'browser_type', input: { ref: ref(r, 'textbox', '아이디'), text: USERNAME } });
const submit: Step = (r) => ({ tool: 'browser_click', input: { ref: ref(r, 'button', '로그인') } });
const done: Step = () => ({ text: '로그인했어요' });
const fillAndSubmit: Step[] = [typeUser, fill, after('넣었다', submit), read, done];

async function play(device: Device, steps: Step[]): Promise<number> {
  stack.llm.script(steps);
  return device.say('가게에 로그인해 줘');
}

async function finished(device: Device, from: number): Promise<void> {
  await device.succeeded(from);
  expect(stack.llm.unexpected).toEqual([]);
  expect(stack.llm.left).toBe(0);
}

// ── 접근 기록 ──

interface UseEvent {
  t: string;
  [key: string]: unknown;
}

/** 앱이 하는 것처럼: 서명한 목록을 받아 이름의 본문을 읽고 로그 키로 푼다. */
async function useEvents(device: Device): Promise<UseEvent[]> {
  const api = new EnclaveNodeVault({ url: stack.gateUrl, token: stack.gateTokens.api });
  const [node] = await api.nodes();
  const { request } = listRequest(device.keys, 'e');
  const { statement } = await api.listLog(request);
  const { names } = openSigned<{ names: string[] }>(unb64u(node!.node), 'pickle.secure.v4.statement\n', statement);
  const reader = new MinioUseLogReader({ endpoint: env.VAULT_MINIO_URL!, accessKey: env.VAULT_READER_USER!, secretKey: env.VAULT_READER_PASSWORD!, logName: env.VAULT_LOG_NAME! });
  const found = await reader.read({ keyId: device.keys.keyId, family: 'e', names });
  return found.flatMap(({ name, body }) => {
    verifyLogName(device.keys, `${logPrefix(device.keys.keyId)}/e/${name}`, body!);
    return openLogBody<{ events: UseEvent[] }>(device.keys, body!).events;
  });
}

const releases = async (device: Device) => (await useEvents(device)).filter((e) => e.t === 'secret_release');

// ── 흔적 뒤지기 ──

const compose = (...args: string[]) => {
  const [command, ...base] = env.VAULT_COMPOSE!.split(' ');
  return execFileSync(command!, [...base, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
};

async function dbDump(): Promise<string[]> {
  const { rows } = await stack.db.pool.query<{ name: string }>("select format('%I.%I', table_schema, table_name) as name from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')");
  return Promise.all(rows.map(async ({ name }) => `${name}\n${(await stack.db.pool.query<{ row: string }>(`select t::text as row from ${name} t`)).rows.map((r) => r.row).join('\n')}`));
}

async function redisDump(): Promise<string[]> {
  const out: string[] = [];
  const read: Record<string, (key: string) => Promise<unknown>> = {
    string: (k) => stack.redis.get(k),
    hash: (k) => stack.redis.hgetall(k),
    list: (k) => stack.redis.lrange(k, 0, -1),
    set: (k) => stack.redis.smembers(k),
    zset: (k) => stack.redis.zrange(k, '0', '-1'),
    stream: (k) => stack.redis.xrange(k, '-', '+'),
  };
  for (const key of await stack.redis.keys('*')) {
    const type = await stack.redis.type(key);
    out.push(`${key} ${JSON.stringify(await read[type]?.(key))}`);
  }
  return out;
}

async function objectDump(): Promise<string[]> {
  const at = new URL(env.VAULT_MINIO_URL!);
  const client = new Client({ endPoint: at.hostname, port: Number(at.port), useSSL: false, accessKey: env.VAULT_ROOT_USER!, secretKey: env.VAULT_ROOT_PASSWORD! });
  const out: string[] = [];
  for (const { name: bucket } of await client.listBuckets()) {
    for await (const found of client.listObjects(bucket, '', true, { IncludeVersion: true })) {
      const { name, versionId, isDeleteMarker } = found as unknown as { name: string; versionId?: string; isDeleteMarker?: boolean };
      if (isDeleteMarker) continue;
      const chunks: Buffer[] = [];
      for await (const chunk of await client.getObject(bucket, name, versionId ? { versionId } : {})) chunks.push(chunk as Buffer);
      out.push(`${bucket}/${name}\n${Buffer.concat(chunks).toString('latin1')}`);
    }
  }
  return out;
}

describe.runIf(env.VAULT_NODE_URL)('로그인 e2e', { timeout: 60_000 }, () => {
  let device: Device;

  beforeAll(async () => {
    stack = await createStack();
    device = await createDevice(stack);
  }, 90_000);
  afterAll(async () => {
    device?.close();
    await stack?.close();
  }, 60_000);

  /** 실패하면 프로세스 로그를 비밀번호를 가려 남긴다. */
  const explain = () =>
    onTestFailed(() => {
      const tail = (s: string) => s.split(PASSWORD).join('«password»').split('\n').slice(-30).join('\n');
      const { api, worker } = stack.logs();
      console.log(`[api]\n${tail(api)}\n[worker]\n${tail(worker)}\n[대본] ${stack.llm.unexpected.join(' / ')} (남은 차례 ${stack.llm.left})`);
    });

  it('키를 만들고 접근을 켠 뒤, 저장한 로그인으로 들어가고 접근 기록이 남는다', async () => {
    explain();
    await device.register();
    await device.turnOn();
    expect(Date.parse((await device.accessUntil())!)).toBeGreaterThan(Date.now());

    const from = await play(device, [open(SHOP_HOST), read, () => ({ tool: 'request_login', input: {} }), after('saved: ', typeUser), fill, after('넣었다', submit), read, done]);
    const card = await device.inputCard(from, 'login');
    await device.saveLogin(card, { site: SHOP_HOST, username: USERNAME, password: PASSWORD });
    await finished(device, from);

    expect(await stack.hits()).toMatchObject({ '/login/ok': 1, '/account': 1 });
    const used = await releases(device);
    expect(used).toHaveLength(1);
    expect(JSON.stringify(used[0])).toContain(`가게 로그인 · ${SHOP_HOST}`);
  });

  it('이름이 비슷한 사이트와 http 에는 넣지 않는다', async () => {
    explain();
    const from = await play(device, [
      open(LOOKALIKE_HOST),
      read,
      fill,
      after('저장한 사이트의 화면이 아니라서', open(PLAIN_HTTP_HOST)),
      read,
      fill,
      // 마지막 도구가 거절인 채로 끝나면 작업이 실패가 된다.
      after('https 사이트의 화면이 아니라서', read),
      done,
    ]);
    await finished(device, from);
    expect(await releases(device)).toHaveLength(1);
    expect((await stack.hits())['/login/ok']).toBe(1);
  });

  it('접근이 꺼져 있으면 켜 달라고 묻고, 켜면 이어서 들어간다', async () => {
    explain();
    await device.turnOff();
    expect(Date.parse((await device.accessUntil())!)).toBeLessThanOrEqual(Date.now());

    const from = await play(device, [open(SHOP_HOST), read, fill, after('접근이 꺼져 있다', () => ({ tool: 'request_access', input: {} })), after('접근이 켜졌다', read), ...fillAndSubmit]);
    const card = await device.inputCard(from, 'access');
    await device.turnOn();
    await device.completeAccess(card);
    await finished(device, from);
    expect((await stack.hits())['/login/ok']).toBe(2);
  });

  it('노드가 다시 시작하면 접근을 다시 켠 뒤 들어간다', async () => {
    explain();
    compose('restart', 'vault-node');
    // 호스트 포트를 정해 두지 않아 다시 시작하면 바뀔 수 있다.
    stack.gateConfig.nodeUrl = new URL(`http://${compose('port', 'vault-node', '8080')}`);
    for (;;) {
      const res = await fetch(`${stack.gateUrl}/v4/attestation`, { headers: { authorization: `Bearer ${stack.gateTokens.api}` } }).catch(() => null);
      if (res?.ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const from = await play(device, [open(SHOP_HOST), read, fill, after('접근이 꺼져 있다', () => ({ tool: 'request_access', input: {} })), after('접근이 켜졌다', read), ...fillAndSubmit]);
    const card = await device.inputCard(from, 'access');
    await device.turnOn();
    await device.completeAccess(card);
    await finished(device, from);
    expect((await stack.hits())['/login/ok']).toBe(3);
    expect(await releases(device)).toHaveLength(3);
  });

  it('비밀번호는 DB·Redis·객체·로그·WS 프레임·모델 요청 어디에도 없다', async () => {
    const { api, worker } = stack.logs();
    const places = {
      db: await dbDump(),
      redis: await redisDump(),
      objects: await objectDump(),
      logs: [api, worker, compose('logs', '--no-color', 'vault-node', 'minio'), ...stack.launcher.logs],
      app: device.received,
      llm: stack.llm.requests,
    };
    const forms = [PASSWORD, Buffer.from(PASSWORD).toString('base64').replace(/=+$/, ''), Buffer.from(PASSWORD).toString('base64url')];
    const found = Object.entries(places).flatMap(([place, texts]) => texts.flatMap((text, i) => (forms.some((f) => text.includes(f) || text.includes(Buffer.from(f).toString('latin1'))) ? [`${place}#${i}`] : [])));
    expect(found).toEqual([]);
    // 뒤진 곳이 빈 것이 아니다: 아이디와 사이트는 있어야 할 곳에 있다.
    for (const place of ['db', 'app', 'llm'] as const) expect(places[place].join('\n'), place).toContain(USERNAME);
    expect(places.objects.length).toBeGreaterThan(0);
    expect(places.redis.length).toBeGreaterThan(0);
  });
});
