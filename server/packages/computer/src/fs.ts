import { computerFetch } from './computerFetch.js';
import { normalizeTaskPath, PathRejected, taskDir, type TaskPath } from './paths.js';

/** 컴퓨터 컨테이너의 `/process` · `/fs` API 중 쓰는 것만. 시험에서 가짜를 끼운다. */
export interface ComputerFs {
  /** 셸 없이 명령 하나를 돌린다. */
  exec(command: string, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  readFile(path: string): Promise<Uint8Array>;
}

export interface KernelFsOptions {
  /** launcher 가 알려 준 `http://{host}:{apiPort}`. */
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
  /** 요청 하나의 제한(ms). */
  timeoutMs?: number;
}

/** kernel-images 의 `/fs/write_file`·`/process/exec` 를 부르는 클라이언트. */
export class KernelFs implements ComputerFs {
  private readonly base: string;
  private readonly doFetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(o: KernelFsOptions) {
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.doFetch = o.fetch ?? computerFetch;
    this.timeoutMs = o.timeoutMs ?? 20_000;
  }

  async exec(command: string, args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const res = await this.doFetch(`${this.base}/process/exec`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command, args, timeout_sec: 10 }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new Error(`컨테이너 exec 실패: HTTP ${res.status}`);
    const j = (await res.json()) as { exit_code?: number; stdout_b64?: string; stderr_b64?: string };
    const dec = (b?: string) => (b ? Buffer.from(b, 'base64').toString('utf8') : '');
    return { exitCode: j.exit_code ?? -1, stdout: dec(j.stdout_b64), stderr: dec(j.stderr_b64) };
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    const res = await this.doFetch(`${this.base}/fs/write_file?${new URLSearchParams({ path, mode: '644' })}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: data as BodyInit,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status !== 201 && !res.ok) throw new Error(`컨테이너 파일 쓰기 실패: HTTP ${res.status}`);
  }

  async readFile(path: string): Promise<Uint8Array> {
    const res = await this.doFetch(`${this.base}/fs/read_file?${new URLSearchParams({ path })}`, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`컨테이너 파일 읽기 실패: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** 한 번에 쓸 수 있는 파일 크기(바이트). */
export const MAX_FILE_BYTES = 1_000_000;

export interface WrittenFile extends TaskPath {
  size: number;
}

/**
 * `file_write`: 경로를 정규화하고, 컨테이너에서 실제 경로를 풀어(`realpath -m`) 작업 폴더 밖으로 나가는 심볼릭 링크를 거른 뒤 쓴다.
 */
export async function writeTaskFile(fs: ComputerFs, taskId: string, path: unknown, content: unknown): Promise<WrittenFile> {
  const p = normalizeTaskPath(taskId, path);
  if (typeof content !== 'string') throw new PathRejected('content 는 문자열이어야 한다');
  const data = new TextEncoder().encode(content);
  if (data.byteLength > MAX_FILE_BYTES) throw new PathRejected(`파일이 너무 크다(최대 ${MAX_FILE_BYTES}바이트)`);
  const dir = taskDir(taskId);
  const r = await fs.exec('realpath', ['-m', '--', p.abs]);
  const resolved = r.stdout.trim();
  if (r.exitCode !== 0 || !resolved.startsWith(`${dir}/`)) {
    throw new PathRejected('작업 폴더 밖으로 나가는 경로(심볼릭 링크)는 쓸 수 없다');
  }
  await fs.writeFile(p.abs, data);
  return { ...p, size: data.byteLength };
}
