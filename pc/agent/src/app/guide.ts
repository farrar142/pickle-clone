// 설치 창의 확장 단계(명세 08 §4): 크롬과 확장 폴더를 열고, 확장이 PC 프로그램에 붙으면 넘어간다.
import { existsSync, watch } from 'node:fs';
import { join } from 'node:path';
import type { Terminal } from './register.js';

/** 확장이 붙어 있는 동안 PC 프로그램이 두는 파일. 안에는 확장 버전. */
export const CONNECTED = 'extension-connected';
/** 한 번이라도 붙었으면 남는 파일. */
export const SEEN = 'extension-seen';

/** 넣어 둔 확장은 PC 프로그램이 다시 떠도 30초 알람 안에 붙는다. */
const RECONNECT_MS = 40_000;

const PICTURE = [
  '  크롬 주소창에 Ctrl+V, Enter',
  '',
  '  ① 개발자 모드 켜기        확장 화면 오른쪽 위   개발자 모드 [ ==O ]',
  '  ② 폴더 끌어다 놓기        [ 피클 확장 ] ------> [ 확장 화면 아무 곳 ]',
  '',
];

export interface ExtensionStepOptions {
  dir: string;
  /** 크롬과 확장 폴더를 열고 주소를 클립보드에 넣는다. */
  open(): void;
  reconnectMs?: number;
}

/** 확장이 붙으면 true, 사람이 건너뛰면 false. */
export async function extensionStep(terminal: Terminal, o: ExtensionStepOptions): Promise<boolean> {
  const connected = join(o.dir, CONNECTED);
  const done = new AbortController();
  const watcher = watch(o.dir, () => {
    if (existsSync(connected)) done.abort();
  });
  try {
    if (existsSync(connected)) done.abort();
    // 덮어 깐 것이면 넣어 둔 확장이 다시 붙기를 먼저 기다린다.
    else if (existsSync(join(o.dir, SEEN))) {
      terminal.print('[2/3] 크롬 확장 — 연결을 기다리는 중');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, o.reconnectMs ?? RECONNECT_MS);
        done.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    if (!done.signal.aborted) {
      terminal.print('[2/3] 크롬 확장');
      o.open();
      PICTURE.forEach((line) => terminal.print(line));
      try {
        await terminal.ask('  연결을 기다리는 중… (Enter: 건너뛰기) ', done.signal);
        return false;
      } catch (e) {
        if (!done.signal.aborted) throw e;
        terminal.print('');
      }
    }
    terminal.print('[2/3] 크롬 확장 — 연결됨');
    return true;
  } finally {
    watcher.close();
  }
}
