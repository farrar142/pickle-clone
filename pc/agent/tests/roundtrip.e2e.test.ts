// 윈도우 러너에서만: `install.ps1` → 등록 → 자동 시작 → 가짜 서버가 시키는 일 한 바퀴.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PcCall, PcResult, PcToolName } from '@pickle/pc-protocol';
import { FakePhone } from '@pickle/pc-protocol/testing';
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { findChrome, launchChrome, type RunningChrome } from './chrome.js';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const chrome = findChrome();

// 러너의 PowerShell 7 모듈 경로를 물려받으면 압축 모듈이 깨진다. 실패는 바로 던진다.
const ps = (command: string): string =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$env:PSModulePath = "$PSHOME\\Modules"; $ErrorActionPreference = 'Stop'; ${command}`], { encoding: 'utf8' }).trim();

const body = async (req: IncomingMessage): Promise<string> => {
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) text += chunk;
  return text;
};

/** 등록 API·PC WebSocket·큰 결과 올리기, 그리고 연 페이지. */
async function fakeServer() {
  const phone = new FakePhone('시험 사용자');
  const userId = randomUUID();
  const pcId = randomUUID();
  let started: { codeHash: string; pcPublicKey: string; pcMac: string } | null = null;
  let approved: object | null = null;
  let socket: WebSocket | null = null;
  const waiting = new Map<string, (result: PcResult) => void>();
  const uploads = new Map<string, string>();

  const server = createServer((req, res) => {
    void (async () => {
      const json = (value: unknown): void => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      const url = req.url!;
      if (req.method === 'POST' && url === '/v1/pc/pair') {
        started = JSON.parse(await body(req)) as typeof started;
        return json({ pcId, expiresAt: Date.now() + 5 * 60_000 });
      }
      if (url === `/v1/pc/pair/${pcId}`) return json(approved ?? { status: 'pending' });
      if (url.startsWith('/v1/pc/uploads/')) {
        const id = uploads.get(url.split('/').at(-1)!)!;
        waiting.get(id)?.(JSON.parse(await body(req)) as PcResult);
        return json({});
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>시험 가게</title><h1>시험 가게의 첫 화면</h1>');
    })();
  });
  const sockets = new WebSocketServer({ server, path: '/v1/pc/ws' });
  sockets.on('connection', (ws) => {
    ws.on('message', (data) => {
      const frame = JSON.parse(String(data)) as { type: string; id?: string; result?: PcResult };
      if (frame.type === 'auth') {
        socket = ws;
        ws.send(JSON.stringify({ type: 'ready', cap: null }));
      } else if (frame.type === 'response') waiting.get(frame.id!)?.(frame.result!);
    });
    ws.send(JSON.stringify({ type: 'challenge', nonce: randomUUID() }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const send = async (call: PcCall): Promise<PcResult> => {
    const uploadId = randomUUID();
    uploads.set(uploadId, call.id);
    const result = new Promise<PcResult>((resolve) => waiting.set(call.id, resolve));
    socket!.send(JSON.stringify({ type: 'request', uploadId, ...call }));
    return result;
  };
  const call = (tool: PcToolName, input: PcCall['input'], taskId = randomUUID() as string, seq = 1): PcCall => ({ id: randomUUID(), taskId, seq, tool, input, level: 'ask_when_needed', tainted: false });

  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    connected: () => socket !== null && socket.readyState === socket.OPEN,
    /** 앱의 「PC 추가」. */
    approvePairing(code: string) {
      const { name, displayName, phonePublicKey, phoneMac, cap } = phone.confirm(code, { pcId, userId, ...started! }, '시험 PC', 'ask_when_needed');
      approved = { status: 'approved', name, userId, displayName, phonePublicKey, phoneMac, cap };
    },
    call,
    send,
    /** 카드의 「실행」: 같은 순번에 폰 서명을 실어 다시 보낸다. */
    async approve(asked: PcCall, result: PcResult): Promise<PcResult> {
      if (result.status !== 'ask') throw new Error(JSON.stringify(result));
      const again = { ...asked, id: randomUUID() };
      return send({ ...again, approval: phone.approve(pcId, again, result.ask) });
    },
    close: () => new Promise<void>((resolve) => (sockets.clients.forEach((c) => c.terminate()), server.closeAllConnections(), server.close(() => resolve()))),
  };
}

const done = (result: PcResult): string => {
  if (result.status !== 'done' || !result.ok) throw new Error(JSON.stringify(result).slice(0, 2000));
  return result.output.text;
};

describe.skipIf(process.platform !== 'win32' || !process.env.PC_E2E)('설치한 PC 프로그램의 한 바퀴', () => {
  const unzipped = mkdtempSync(join(tmpdir(), '피클 설치 '));
  const program = join(process.env.LOCALAPPDATA ?? '', 'Pickle');
  const work = join(homedir(), 'pickle-roundtrip');
  let server: Awaited<ReturnType<typeof fakeServer>>;
  let browser: RunningChrome;

  const log = (): string => (existsSync(join(program, 'agent.log')) ? readFileSync(join(program, 'agent.log'), 'utf8') : '');
  const processes = (): number => Number(ps(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${program}\\', 'OrdinalIgnoreCase') }).Count`));

  beforeAll(async () => {
    server = await fakeServer();
    mkdirSync(work, { recursive: true });
    const folder = join(unzipped, 'folder');
    execFileSync(process.execPath, [fileURLToPath(new URL('../installer/pack.mjs', import.meta.url)), folder], { stdio: 'inherit' });
    const installed = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(folder, 'install.ps1'), '-NoRegister', '-NoOpen'], { stdio: ['ignore', 'inherit', 'inherit'], timeout: 90_000 });
    expect(installed.status).toBe(0);

    // 등록 창: 시작 메뉴의 바로 가기가 부르는 것.
    const register = spawn(join(program, 'node.exe'), [join(program, 'app', 'main.js'), 'register', server.origin], { stdio: ['pipe', 'pipe', 'inherit'] });
    let shown = '';
    register.stdout.setEncoding('utf8').on('data', (chunk: string) => (shown += chunk));
    const exited = new Promise((resolve) => register.once('exit', resolve));
    // 확장을 아직 넣지 않았으니 확장 단계에서 건너뛴다.
    await vi.waitFor(() => expect(shown).toContain('건너뛰기'), { timeout: 30_000, interval: 100 });
    register.stdin.write('\n');
    const code = await vi.waitFor(() => /[0-9A-Z]{4}(-[0-9A-Z]{4}){3}/.exec(shown)![0].replaceAll('-', ''), { timeout: 30_000, interval: 100 });
    server.approvePairing(code);
    await vi.waitFor(() => expect(shown).toContain('창을 닫아요'), { timeout: 30_000, interval: 100 });
    register.stdin.end('\n');
    expect(await exited).toBe(0);

    // 자동 시작: 설치가 띄운 것을 멈추고 로그인 때 도는 Run 값 그대로 띄운다.
    ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${program}\\', 'OrdinalIgnoreCase') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`);
    await vi.waitFor(() => expect(processes()).toBe(0), { timeout: 30_000, interval: 500 });
    writeFileSync(join(program, 'agent.log'), '');
    ps(`$run = (Get-ItemProperty 'Registry::${RUN_KEY}').Pickle; Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $run } | Out-Null`);
    await vi.waitFor(() => expect(server.connected()).toBe(true), { timeout: 30_000, interval: 200 });

    browser = await launchChrome({ ...chrome!, extensions: [join(program, 'extension')], headless: false, hostManifest: join(program, 'bridge', 'com.pickle.pc.json') });
  }, 240_000);

  afterAll(async () => {
    process.stdout.write(`agent.log\n${log()}\n`);
    await browser?.stop();
    spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(program, 'uninstall.ps1'), '-Quiet'], { stdio: 'inherit', timeout: 60_000 });
    await server?.close();
    for (const path of [unzipped, work]) rmSync(path, { recursive: true, force: true });
  }, 90_000);

  it('집 안 주소를 열 때 묻고, 승인하면 열어 읽는다', async () => {
    const taskId = randomUUID();
    // 시간을 넘기면 어디서 멈췄는지 남긴다. agent 의 마지막 줄은 `afterAll` 이 낸다.
    let step = '열기: 물음을 기다림';
    onTestFailed(async () => {
      process.stdout.write(`멈춘 단계: ${step}\n`);
      const targets = await browser.cdp<{ targetInfos: Array<{ type: string; url: string }> }>('Target.getTargets').catch((e: unknown) => String(e));
      process.stdout.write(`크롬: ${JSON.stringify(targets)}\n`);
    });
    const open = server.call('browser_open', { url: `${server.origin}/` }, taskId, 1);
    const asked = await server.send(open);
    step = '열기: 승인 뒤 결과를 기다림';
    expect(asked).toMatchObject({ status: 'ask', ask: { reasons: ['local_address'], folder: `${server.origin}/` } });
    expect(done(await server.approve(open, asked))).toContain('시험 가게');
    step = '읽기';
    expect(done(await server.send(server.call('browser_read', {}, taskId, 2)))).toContain('시험 가게의 첫 화면');
    step = '다른 일의 열기';
    // 다른 일은 다시 묻는다. 거절하면 보내지 않으므로 아무것도 열리지 않는다.
    expect(await server.send(server.call('browser_open', { url: `${server.origin}/` }))).toMatchObject({ status: 'ask' });
  }, 60_000);

  it('명령은 읽기는 바로, 지우기는 승인해야 한다', async () => {
    const file = join(work, '명령.txt');
    writeFileSync(file, '내용');
    expect(done(await server.send(server.call('pc_run', { command: `Get-ChildItem -LiteralPath '${work}'`, explain: '목록' })))).toContain('명령.txt');
    const remove = server.call('pc_run', { command: `Remove-Item -LiteralPath '${file}'`, explain: '지우기' });
    const asked = await server.send(remove);
    expect(asked).toMatchObject({ status: 'ask' });
    // 거절: 서버는 다시 보내지 않는다.
    expect(existsSync(file)).toBe(true);
    done(await server.approve(remove, asked));
    expect(existsSync(file)).toBe(false);
  }, 60_000);

  it('새 파일은 「피클」에 바로 쓰고, 있는 파일을 덮으려면 승인해야 한다', async () => {
    const fresh = join(homedir(), '피클', `roundtrip-${randomUUID()}.txt`);
    done(await server.send(server.call('pc_write', { path: fresh, content: '새 글' })));
    expect(readFileSync(fresh, 'utf8')).toBe('새 글');
    rmSync(fresh);

    const old = join(work, '있던 파일.txt');
    writeFileSync(old, '전');
    const write = server.call('pc_write', { path: old, content: '후' });
    const asked = await server.send(write);
    expect(asked).toMatchObject({ status: 'ask', ask: { reasons: ['overwrite'] } });
    expect(readFileSync(old, 'utf8')).toBe('전');
    done(await server.approve(write, asked));
    expect(readFileSync(old, 'utf8')).toBe('후');
  }, 60_000);
});
