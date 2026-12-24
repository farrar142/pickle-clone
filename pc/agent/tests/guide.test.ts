import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONNECTED, extensionStep, SEEN } from '../src/app/guide.js';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function setup(answer: 'enter' | 'never') {
  const dir = mkdtempSync(join(tmpdir(), 'pickle-guide-'));
  dirs.push(dir);
  const printed: string[] = [];
  const asked = vi.fn();
  const terminal = {
    print: (line: string) => void printed.push(line),
    ask: (question: string, signal?: AbortSignal) => {
      asked(question);
      return answer === 'enter' ? Promise.resolve('') : new Promise<string>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    },
  };
  const connect = () => writeFileSync(join(dir, CONNECTED), '0.2.2');
  return { dir, terminal, printed, asked, connect, options: { dir, open: vi.fn() } };
}

describe('확장 단계', () => {
  it('확장이 붙으면 스스로 넘어간다', async () => {
    const { terminal, printed, asked, connect, options } = setup('never');
    const step = extensionStep(terminal, options);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    connect();
    expect(await step).toBe(true);
    expect(options.open).toHaveBeenCalled();
    expect(printed.at(-1)).toContain('연결됨');
  });

  it('Enter 로 건너뛴다', async () => {
    const { terminal, options } = setup('enter');
    expect(await extensionStep(terminal, options)).toBe(false);
  });

  it('이미 붙어 있으면 아무것도 열지 않는다', async () => {
    const { terminal, asked, connect, options } = setup('never');
    connect();
    expect(await extensionStep(terminal, options)).toBe(true);
    expect(options.open).not.toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
  });

  it('덮어 깐 것이면 다시 붙기를 기다리고 열지 않는다', async () => {
    const { dir, terminal, printed, connect, options } = setup('never');
    writeFileSync(join(dir, SEEN), '');
    const step = extensionStep(terminal, options);
    await vi.waitFor(() => expect(printed).not.toEqual([]));
    connect();
    expect(await step).toBe(true);
    expect(options.open).not.toHaveBeenCalled();
  });
});
