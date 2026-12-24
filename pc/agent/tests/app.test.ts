import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PcRuntime, PcLink } from '@pickle/pc-protocol/agent';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { followConfig, onUninstallRequest, serve, UNINSTALL_REQUEST } from '../src/app/agent.js';
import { loadConfig, loadLowered, saveConfig, saveLowered, serverUrl, type Config } from '../src/app/config.js';
import { fingerprintOf, pinServer, probeCertificate, showFingerprint } from '../src/app/pin.js';
import { register, type RegisterOptions } from '../src/app/register.js';

const dirs: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pickle-app-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const config = (pcId = 'pc-test'): Config => ({
  baseUrl: 'https://pickle.invalid',
  pcId,
  privateKey: generateKeyPairSync('ed25519').privateKey,
  name: '시험 PC',
  userId: 'user-test',
  displayName: '시험',
  phonePublicKey: 'fake-phone-key',
  cap: {} as Config['cap'],
});

describe('서버 주소', () => {
  it.each([
    ['pickle.invalid', 'https://pickle.invalid'],
    [' https://pickle.invalid:8443/ ', 'https://pickle.invalid:8443'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'],
  ])('%s', (input, url) => expect(serverUrl(input)).toBe(url));

  it.each(['', 'http://pickle.invalid', 'ftp://pickle.invalid', 'https://a:b@pickle.invalid', 'https://pickle.invalid/?x=1', 'https://'])('받지 않는다: %s', (input) => expect(serverUrl(input)).toBeNull());
});

it('등록은 저장했다가 그대로 읽는다', () => {
  const dir = folder();
  expect(loadConfig(dir)).toBeNull();
  const saved = { ...config(), pin: 'AB12AB12AB12AB12' };
  saveConfig(dir, saved);
  const read = loadConfig(dir)!;
  expect(read).toMatchObject({ pcId: saved.pcId, pin: saved.pin, name: '시험 PC' });
  expect(read.privateKey.equals(saved.privateKey)).toBe(true);
});

describe('등록 창', () => {
  const run = async (answers: string[], o: Partial<RegisterOptions> = {}) => {
    const printed: string[] = [];
    let time = 0;
    const pin = vi.fn();
    const result = register(
      { print: (line) => void printed.push(line), ask: async () => answers.shift()! },
      { version: '0.1.0', now: () => time, wait: async (ms) => void (time += ms), probe: async () => null, pin, ...o },
    );
    return { result, printed, pin };
  };
  const pairing = (code: string, answers: (Config | null)[], expiresAt: number) => ({ pcId: 'pc-test', code, expiresAt, poll: async () => answers.shift() ?? null });

  it('주소를 바로 적을 때까지 묻고, 승인되면 끝난다', async () => {
    const approved = config();
    const start = vi.fn(async () => pairing('ABCDEFGHJKMNPQRS', [null, approved], 60_000));
    const { result, printed, pin } = await run(['http://pickle.invalid', 'pickle.invalid'], { start });
    await expect(result).resolves.toEqual(approved);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: 'https://pickle.invalid' }));
    expect(printed.join('\n')).toContain('ABCD-EFGH-JKMN-PQRS');
    expect(pin).not.toHaveBeenCalled();
  });

  it('코드가 만료되면 새 코드를 만든다', async () => {
    const approved = config();
    const pairings = [pairing('AAAAAAAAAAAAAAAA', [], 4000), pairing('BBBBBBBBBBBBBBBB', [approved], 60_000)];
    const { result, printed } = await run([''], { server: 'pickle.invalid', start: async () => pairings.shift()! });
    await expect(result).resolves.toEqual(approved);
    expect(printed.join('\n')).toContain('BBBB-BBBB');
  });

  it('자체 서명 인증서는 지문을 보이고, 맞다고 해야 고정한다', async () => {
    const approved = config();
    const probe = async () => 'AB12CD34EF56AB78';
    const accepted = await run(['y'], { server: 'pickle.invalid', probe, start: async () => pairing('CCCCCCCCCCCCCCCC', [approved], 60_000) });
    await expect(accepted.result).resolves.toEqual({ ...approved, pin: 'AB12CD34EF56AB78' });
    expect(accepted.printed.join('\n')).toContain('AB12 CD34 EF56 AB78');
    expect(accepted.pin).toHaveBeenCalledWith('AB12CD34EF56AB78');

    const start = vi.fn();
    const refused = await run(['n'], { server: 'pickle.invalid', probe, start });
    await expect(refused.result).rejects.toThrow('지문');
    expect(start).not.toHaveBeenCalled();
  });
});

describe('접속', () => {
  const link = (code: number, revoked = false): PcLink => ({ ready: Promise.resolve(), closed: Promise.resolve({ code, revoked }), close: () => {} });
  const runtime = { acceptCap: () => true, cancelAll: () => {} } as unknown as PcRuntime;

  it('끊기면 점점 늦춰 다시 붙고, 앱에서 끊으면 열쇠를 지우고 끝낸다', async () => {
    const dir = folder();
    saveConfig(dir, config());
    const links = [link(1006), link(4426), link(4401, true)];
    const waits: number[] = [];
    const connect = vi.fn(() => links.shift()!);
    await serve({ dir, config: config(), runtime, version: '0.1.0', signal: new AbortController().signal, connect, wait: async (ms) => void waits.push(ms) });
    expect(connect).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([1000, 60_000]);
    expect(loadConfig(dir)).toBeNull();
  });

  it('앱에서 끊거나 등록을 놓으면 돌던 일을 멈추고, 통신이 끊긴 것만으로는 멈추지 않는다', async () => {
    const cancelAll = vi.fn();
    const serving = (links: PcLink[], signal = new AbortController().signal, wait = async (): Promise<void> => {}) =>
      serve({ dir: folder(), config: config(), runtime: { acceptCap: () => true, cancelAll } as unknown as PcRuntime, version: '0.1.0', signal, connect: () => links.shift()!, wait });

    await serving([link(1006), link(4401, true)], undefined, async () => expect(cancelAll).not.toHaveBeenCalled());
    expect(cancelAll).toHaveBeenCalledTimes(1);

    // 다시 붙기를 기다리는 동안 PC 에서 끊었다.
    const abort = new AbortController();
    await serving([link(1006)], abort.signal, async () => abort.abort());
    expect(cancelAll).toHaveBeenCalledTimes(2);
  });

  it('등록이 생기면 붙고, 바뀌면 다시 읽는다', async () => {
    const dir = folder();
    const stop = new AbortController();
    const seen: string[] = [];
    const done = followConfig(dir, stop.signal, (c, signal) => {
      seen.push(c.pcId);
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve()));
    });
    saveConfig(dir, config('pc-first'));
    await vi.waitFor(() => expect(seen).toEqual(['pc-first']));
    saveConfig(dir, config('pc-second'));
    await vi.waitFor(() => expect(seen).toEqual(['pc-first', 'pc-second']));
    stop.abort();
    await done;
  });

  it('지우기가 부탁하면 확장에 지우라고 하고 부탁 파일을 치운다', async () => {
    const dir = folder();
    const request = vi.fn(async () => {
      throw new Error('확장 연결이 끊겼다');
    });
    const close = onUninstallRequest(dir, { link: { request, onEvent: () => {} } });
    writeFileSync(join(dir, UNINSTALL_REQUEST), '');
    await vi.waitFor(() => expect(existsSync(join(dir, UNINSTALL_REQUEST))).toBe(false));
    expect(request).toHaveBeenCalledWith('uninstall', {});
    close();
  });
});

const openssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!openssl)('인증서 고정', () => {
  let url: string;
  let fingerprint: string;
  let requests = 0;
  let server: ReturnType<typeof createServer>;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pickle-pin-'));
    const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=pickle-test', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_, res) => {
      requests++;
      res.end('ok');
    });
    fingerprint = fingerprintOf(new X509Certificate(readFileSync(cert)).raw);
    rmSync(dir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    pinServer(undefined);
    server.closeAllConnections();
    server.close();
  });

  it('보통의 검사를 못 지나는 인증서는 지문을 돌려주고 요청은 보내지 않는다', async () => {
    await expect(probeCertificate(url)).resolves.toBe(fingerprint);
    expect(showFingerprint(fingerprint)).toMatch(/^([0-9A-F]{4} ){3}[0-9A-F]{4}$/);
    expect(requests).toBe(0);
  });

  it('고정한 지문의 서버에만 요청이 간다', async () => {
    await expect(fetch(url)).rejects.toThrow();
    pinServer('0000000000000000');
    await expect(fetch(url)).rejects.toThrow();
    expect(requests).toBe(0);
    pinServer(fingerprint);
    await expect(fetch(url).then((r) => r.text())).resolves.toBe('ok');
    pinServer(undefined);
    await expect(fetch(`${url}/again`)).rejects.toThrow();
    expect(requests).toBe(1);
  });
});

it('팝업에서 낮춘 상한은 등록과 따로 남는다', () => {
  const dir = folder();
  expect(loadLowered(dir)).toBeNull();
  saveLowered(dir, 'ask_always');
  expect(loadLowered(dir)).toBe('ask_always');
  writeFileSync(join(dir, 'lowered-level'), 'anything');
  expect(loadLowered(dir)).toBeNull();
});
