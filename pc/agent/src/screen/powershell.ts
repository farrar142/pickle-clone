// `ScreenReader` 의 윈도우 구현. PowerShell 도우미 하나를 띄워 두고 한 줄씩 묻는다.
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { commandEnv, killTree } from '../command/powershell.js';
import { CaptureRefused, SHOT_EDGE, type ScreenElement, type ScreenReader, type ScreenRect, type ScreenShot, type ScreenWindow } from './driver.js';
import { HELPER_SCRIPT } from './helperScript.js';

/** 첫 컴파일이 느린 PC 를 기다린다. */
const START_TIMEOUT_MS = 30_000;
const TIMEOUT_MS = 20_000;
/** base64 2MB 를 넘는 PNG 는 JPEG 로 바꾼다(명세 10 §9). */
const SHOT_LIMIT = 2 * 1024 * 1024;

// 도우미 본문은 명령줄에 싣기에 길어 첫 줄로 건넨다.
const BOOT = "$in = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8); . ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($in.ReadLine()))))";

interface Line {
  ready?: boolean;
  id?: number;
  result?: unknown;
  error?: string;
}

interface Helper {
  child: ChildProcess;
  ready: Promise<void>;
  waiting: Map<number, (line: Line) => void>;
}

export class PowerShellScreen implements ScreenReader {
  private helper: Helper | null = null;
  private next = 0;

  constructor(private readonly o: { exe: string; env?: NodeJS.ProcessEnv }) {}

  async windows(): Promise<ScreenWindow[]> {
    return (await this.call({ op: 'windows' })) as ScreenWindow[];
  }

  async tree(window: number): Promise<ScreenElement[]> {
    return (await this.call({ op: 'tree', window })) as ScreenElement[];
  }

  async capture(window: number, masked: ScreenRect[]): Promise<ScreenShot> {
    const shot = (await this.call({ op: 'capture', window, masked, edge: SHOT_EDGE, limit: SHOT_LIMIT })) as Omit<ScreenShot, 'data'> & { data: string; refused?: CaptureRefused['why'] | 'gone' };
    if (shot.refused === 'gone') throw new Error('그 창이 없어요.');
    if (shot.refused) throw new CaptureRefused(shot.refused);
    const { width, height, left, top, scale, mediaType } = shot;
    return { width, height, left, top, scale, mediaType, data: Buffer.from(shot.data, 'base64') };
  }

  close(): void {
    if (this.helper) killTree(this.helper.child);
    this.helper = null;
  }

  private start(): Helper {
    const child = spawn(this.o.exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(BOOT, 'utf16le').toString('base64')], {
      env: commandEnv(this.o.env ?? process.env),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const waiting = new Map<number, (line: Line) => void>();
    let started: (error?: Error) => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => started(new Error('화면 도우미가 뜨지 않아요.')), START_TIMEOUT_MS);
      started = (error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
    });
    const helper = { child, ready, waiting };
    const gone = (): void => {
      started(new Error('화면 도우미를 띄우지 못했어요.'));
      for (const answer of waiting.values()) answer({ error: 'exited' });
      waiting.clear();
      if (this.helper === helper) this.helper = null;
    };
    child.on('error', gone);
    child.on('exit', gone);
    child.stdin!.on('error', () => {});
    createInterface({ input: child.stdout! }).on('line', (text) => {
      let line: Line;
      try {
        line = JSON.parse(text) as Line;
      } catch {
        return;
      }
      if (line.ready) started();
      else waiting.get(line.id!)?.(line);
    });
    child.stdin!.write(`${Buffer.from(HELPER_SCRIPT, 'utf8').toString('base64')}\n`);
    return helper;
  }

  private async call(request: Record<string, unknown>): Promise<unknown> {
    const helper = (this.helper ??= this.start());
    try {
      await helper.ready;
    } catch (error) {
      this.close();
      throw error;
    }
    const id = ++this.next;
    const line = await new Promise<Line>((resolve) => {
      // 답이 없는 창이 있으면 도우미째 끝낸다. 다음 요청이 새로 띄운다.
      const timer = setTimeout(() => this.close(), TIMEOUT_MS);
      helper.waiting.set(id, (answer) => {
        clearTimeout(timer);
        helper.waiting.delete(id);
        resolve(answer);
      });
      helper.child.stdin!.write(`${JSON.stringify({ ...request, id })}\n`);
    });
    if (line.error === 'unmaskable') throw new CaptureRefused('unmaskable');
    if (line.error) throw new Error(`화면을 다루지 못했어요(${line.error}).`);
    return line.result;
  }
}
