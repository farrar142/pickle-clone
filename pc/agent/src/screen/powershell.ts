// `ScreenReader` 의 윈도우 구현. PowerShell 도우미 하나를 띄워 두고 한 줄씩 묻는다.
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { commandEnv, killTree } from '../command/powershell.js';
import type { ScreenKey, ScreenTypeMode } from '@pickle/pc-protocol';
import { CaptureRefused, InputRefused, SHOT_EDGE, type InputRefusal, type PressResult, type ScreenElement, type ScreenEvent, type ScreenInput, type ScreenReader, type ScreenPoint, type TypeResult, type ScreenRect, type ScreenShot, type ScreenWindow } from './driver.js';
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
  event?: 'input' | 'desktop' | 'stop';
  available?: boolean;
}

interface Helper {
  child: ChildProcess;
  ready: Promise<void>;
  waiting: Map<number, (line: Line) => void>;
  watching: boolean;
  bannered: boolean;
}

export class PowerShellScreen implements ScreenReader, ScreenInput {
  private readonly listeners = new Set<(event: ScreenEvent) => void>();
  private helper: Helper | null = null;
  private next = 0;

  constructor(private readonly o: { exe: string; env?: NodeJS.ProcessEnv }) {}

  /** 사용자 입력과 잠금. 훅은 창을 처음 읽거나 만질 때 건다(연결만 한 PC 에는 걸지 않는다). */
  watch(listener: (event: ScreenEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  async windows(): Promise<ScreenWindow[]> {
    return (await this.call({ op: 'windows' })) as ScreenWindow[];
  }

  async tree(window: number): Promise<ScreenElement[]> {
    const result = await this.call({ op: 'tree', window });
    if ((result as { why?: unknown } | null)?.why === 'locked') throw new InputRefused('locked');
    return result as ScreenElement[];
  }

  async capture(window: number, masked: ScreenRect[]): Promise<ScreenShot> {
    const shot = (await this.call({ op: 'capture', window, masked, edge: SHOT_EDGE, limit: SHOT_LIMIT })) as Omit<ScreenShot, 'data'> & { data: string; refused?: CaptureRefused['why'] | 'gone'; why?: 'locked' };
    if (shot.why) throw new InputRefused(shot.why);
    if (shot.refused === 'gone') throw new Error('그 창이 없어요.');
    if (shot.refused) throw new CaptureRefused(shot.refused);
    const { id, width, height, left, top, scale, mediaType } = shot;
    return { id, width, height, left, top, scale, mediaType, data: Buffer.from(shot.data, 'base64') };
  }

  async restore(window: number): Promise<void> {
    await this.act({ op: 'restore', window });
  }

  async press(window: number, ref: string): Promise<PressResult> {
    return (await this.act({ op: 'press', window, ref })).unknown ? 'unknown' : 'done';
  }

  async type(window: number, ref: string, text: string, mode: ScreenTypeMode): Promise<TypeResult> {
    const { typed, why } = await this.act({ op: 'type', window, ref, text, mode }, text.length);
    return { typed: typed ?? 0, ...(why ? { stopped: why } : {}) };
  }

  async key(window: number, key: ScreenKey): Promise<void> {
    await this.act({ op: 'key', window, key });
  }

  async click(window: number, at: ScreenPoint, count: 1 | 2): Promise<void> {
    await this.act({ op: 'click', window, ...at, count });
  }

  async scroll(window: number, at: { ref: string } | ScreenPoint, amount: number): Promise<void> {
    await this.act({ op: 'scroll', window, ...at, amount });
  }

  /** 지금 띠에 보일 프로그램. 도우미가 다시 뜨면 다시 띄운다. */
  private shown: string | null = null;

  /** 띠는 못 띄워도 일은 이어 간다. 도우미를 띄우려고 부르지는 않는다. */
  banner(program: string | null, waiting = false): void {
    this.shown = program;
    if (this.helper) void this.call({ op: 'banner', program, waiting }).catch(() => {});
  }

  /** 아무것도 넣지 못했으면 던지고, 도중에 멈췄으면 `why` 로 돌려준다. */
  private async act(request: Record<string, unknown>, extraMs = 0): Promise<{ typed?: number; why?: InputRefusal; unknown?: boolean }> {
    const result = (await this.call(request, TIMEOUT_MS + extraMs * 20)) as { typed?: number; why?: InputRefusal; unknown?: boolean };
    if (result.why && !result.typed) throw new InputRefused(result.why);
    return result;
  }

  close(): void {
    if (this.helper) killTree(this.helper.child);
    this.helper = null;
  }

  private start(): Helper {
    const child = spawn(this.o.exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(BOOT, 'utf16le').toString('base64')], {
      env: commandEnv(this.o.env ?? process.env),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const waiting = new Map<number, (line: Line) => void>();
    // 뜨기 전의 오류(컴파일 실패 따위)만 까닭으로 남긴다. 뜬 뒤의 것은 창의 글이 섞일 수 있어 버린다.
    let trouble = '';
    let up = false;
    child.stderr!.on('data', (chunk: Buffer) => {
      if (!up && trouble.length < 4000) trouble += chunk.toString('utf8');
    });
    let started: (error?: Error) => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => started(new Error('화면 도우미가 뜨지 않아요.')), START_TIMEOUT_MS);
      started = (error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
    });
    const helper = { child, ready, waiting, watching: false, bannered: false };
    const gone = (): void => {
      started(new Error(`화면 도우미를 띄우지 못했어요. ${trouble}`.trim()));
      for (const answer of waiting.values()) answer({ error: 'exited' });
      waiting.clear();
      if (this.helper === helper) this.helper = null;
    };
    child.on('error', gone);
    child.on('close', gone);
    child.stdin!.on('error', () => {});
    createInterface({ input: child.stdout! }).on('line', (text) => {
      let line: Line;
      try {
        line = JSON.parse(text) as Line;
      } catch {
        return;
      }
      if (line.ready) {
        up = true;
        started();
      } else if (line.event) {
        const event: ScreenEvent = line.event === 'input' ? { type: 'userInput' } : line.event === 'stop' ? { type: 'stopPressed' } : { type: 'desktop', available: line.available === true };
        for (const listener of this.listeners) listener(event);
      } else waiting.get(line.id!)?.(line);
    });
    child.stdin!.write(`${Buffer.from(HELPER_SCRIPT, 'utf8').toString('base64')}\n`);
    return helper;
  }

  private async call(request: Record<string, unknown>, timeoutMs = TIMEOUT_MS): Promise<unknown> {
    const helper = (this.helper ??= this.start());
    try {
      await helper.ready;
    } catch (error) {
      this.close();
      throw error;
    }
    if (!helper.watching && this.listeners.size > 0 && request.op !== 'windows') {
      helper.watching = true;
      helper.child.stdin!.write(`${JSON.stringify({ op: 'watch', id: 0 })}\n`);
    }
    if (!helper.bannered) {
      helper.bannered = true;
      if (this.shown !== null && request.op !== 'banner') helper.child.stdin!.write(`${JSON.stringify({ op: 'banner', program: this.shown, id: 0 })}\n`);
    }
    const id = ++this.next;
    const line = await new Promise<Line>((resolve) => {
      // 답이 없는 창이 있으면 도우미째 끝낸다. 다음 요청이 새로 띄운다.
      const timer = setTimeout(() => this.close(), timeoutMs);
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
