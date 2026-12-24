/** e2e 가 함께 쓰는 것: 가짜 모델의 대본 도우미, 접근 기록 읽기, 흔적 뒤지기. */
import { Client } from 'minio';
import { expect, onTestFailed } from 'vitest';
import { EnclaveNodeVault, MinioUseLogReader } from '@pickle/vault';
import { listRequest, openLogBody, openSigned, unb64u, verifyLogName, logPrefix } from '@pickle/vault/testing';
import type { Device } from './vaultE2e.device.js';
import { compose, type Stack, type Step } from './vaultE2e.stack.js';

const env = process.env;

// ── 대본 ──

/** 모델이 본 것에서 마지막으로 나온 요소의 ref. */
export const ref = (request: string, role: 'textbox' | 'button', name: string): string => {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = [...request.matchAll(new RegExp(`${role} [\\\\"]*${literal}[\\\\"]*(?: \\[(?!ref=)[^\\]]*\\])* \\[ref=([a-z0-9]+)\\]`, 'g'))].at(-1)?.[1];
  if (!found) throw new Error(`접근성 트리에 ${role} 「${name}」 이 없다`);
  return found;
};
/** 시스템 프롬프트의 비밀 목록에 있는 저장한 로그인. */
export const loginItem = (request: string): string => {
  const found = /\[([0-9a-f-]{36})\] 로그인/.exec(request)?.[1];
  if (!found) throw new Error('비밀 목록에 로그인 항목이 없다');
  return found;
};
/** 직전 도구 결과에 이 말이 있어야 다음 차례로 간다. */
export const after = (text: string, step: Step): Step => (request) => {
  if (!request.slice(request.lastIndexOf('"tool_result"')).includes(text)) throw new Error(`직전 결과에 「${text}」 이 없다`);
  return step(request);
};

export async function play(stack: Stack, device: Device, steps: Step[], said: string): Promise<number> {
  stack.llm.script(steps);
  return device.say(said);
}

export async function finished(stack: Stack, device: Device, from: number): Promise<void> {
  await device.succeeded(from);
  expect(stack.llm.unexpected).toEqual([]);
  expect(stack.llm.left).toBe(0);
}

// ── 접근 기록 ──

export interface UseEvent {
  t: string;
  [key: string]: unknown;
}

/** 앱이 하는 것처럼: 서명한 목록을 받아 이름의 본문을 읽고 로그 키로 푼다. */
export async function useEvents(stack: Stack, device: Device): Promise<UseEvent[]> {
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

/** 로그인 상태의 데이터 키를 만들고 푼 기록(명세 §9). */
export const isState = (e: UseEvent): boolean => String(e.name).startsWith('STATE_');
/** 저장한 값을 푼 기록. 로그인 상태를 되살린 것은 뺀다. */
export const releases = async (stack: Stack, device: Device) => (await useEvents(stack, device)).filter((e) => e.t === 'secret_release' && !isState(e));

// ── 흔적 뒤지기 ──

export async function dbDump(stack: Stack): Promise<string[]> {
  const { rows } = await stack.db.pool.query<{ name: string }>("select format('%I.%I', table_schema, table_name) as name from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')");
  return Promise.all(rows.map(async ({ name }) => `${name}\n${(await stack.db.pool.query<{ row: string }>(`select t::text as row from ${name} t`)).rows.map((r) => r.row).join('\n')}`));
}

export async function redisDump(stack: Stack): Promise<string[]> {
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

/**
 * 보관함의 모든 객체(지난 판 포함). worker 는 로그인 상태를 새로 저장하면 앞 암호문을 지우므로,
 * 목록과 읽기 사이에 지워진 것이 있으면 처음부터 다시 읽는다 — 그사이 새로 생긴 객체를 빠뜨리지 않는다.
 */
export async function objectDump(): Promise<string[]> {
  const at = new URL(env.VAULT_MINIO_URL!);
  const client = new Client({ endPoint: at.hostname, port: Number(at.port), useSSL: false, accessKey: env.VAULT_ROOT_USER!, secretKey: env.VAULT_ROOT_PASSWORD! });
  const read = async (): Promise<string[]> => {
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
  };
  for (let left = 4; ; left--) {
    try {
      return await read();
    } catch (e) {
      const { code } = e as { code?: string };
      if (left === 0 || (code !== 'NoSuchKey' && code !== 'NoSuchVersion')) throw e;
    }
  }
}

/** 실패하면 프로세스 로그를 시험 값을 가려 남긴다. */
export function explainOnFailure(stack: () => Stack, secrets: () => string[]): void {
  onTestFailed(() => {
    const { llm, logs } = stack();
    const tail = (s: string) => secrets().reduce((t, v) => t.split(v).join('«secret»'), s).split('\n').slice(-30).join('\n');
    const { api, worker } = logs();
    console.log(`[api]\n${tail(api)}\n[worker]\n${tail(worker)}\n[대본] ${llm.unexpected.join(' / ')} (남은 차례 ${llm.left})`);
  });
}

/** 값이 남을 수 있는 모든 곳(명세 §16). */
export async function traces(stack: Stack, device: Device) {
  const { api, worker } = stack.logs();
  return {
    db: await dbDump(stack),
    redis: await redisDump(stack),
    objects: await objectDump(),
    logs: [api, worker, compose('logs', '--no-color', 'vault-node', 'minio'), ...stack.launcher.logs],
    app: [...device.received],
    llm: [...stack.llm.requests],
  };
}

/** 값이 원문·base64 로 들어 있는 곳의 `이름#번호`. */
export function findText(places: Record<string, string[]>, value: string): string[] {
  const forms = [value, Buffer.from(value).toString('base64').replace(/=+$/, ''), Buffer.from(value).toString('base64url')];
  return Object.entries(places).flatMap(([place, texts]) => texts.flatMap((text, i) => (forms.some((f) => text.includes(f) || text.includes(Buffer.from(f).toString('latin1'))) ? [`${place}#${i}`] : [])));
}
