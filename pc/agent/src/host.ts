// 크롬이 띄우는 native host. 판정 없이 옮기기만 한다: stdin/stdout(native messaging) ↔ PC 프로그램의 pipe.
import { readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import type { BridgeConfig } from './bridge.js';
import { frame, frameReader, split } from './framing.js';

/** PC 프로그램이 뜨기를 기다리며 다시 붙어 보는 간격. */
const RETRY_MS = 500;

// 붙기 전에 온 것은 모아 둔다. 읽고 있어야 크롬이 닫은 것(EOF)도 안다.
const waiting: string[] = [];
let toPipe = (json: string): void => void waiting.push(json);
process.stdin.on('data', frameReader((json) => toPipe(json)));
process.stdin.on('end', () => process.exit(0));

/** PC 프로그램은 뜰 때마다 pipe 와 토큰을 새로 적는다. 붙을 때까지 설정을 다시 읽는다. */
function open(): void {
  const retry = (): void => void setTimeout(open, RETRY_MS);
  let config: BridgeConfig;
  try {
    config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as BridgeConfig;
  } catch {
    return retry();
  }
  const failed = (): void => retry();
  const pipe: Socket = connect(config.pipe, () => {
    pipe.off('error', failed);
    relay(pipe, config.token);
  });
  pipe.once('error', failed);
}

function relay(pipe: Socket, token: string): void {
  pipe.write(`${token}\n`);
  toPipe = (json) => void pipe.write(`${json}\n`);
  waiting.splice(0).forEach(toPipe);
  pipe.setEncoding('utf8');
  let buffer = '';
  pipe.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      for (const part of split(buffer.slice(0, end))) process.stdout.write(frame(part));
      buffer = buffer.slice(end + 1);
    }
  });
  // PC 프로그램이 끝나면 끝난다. 확장이 새 host 를 띄운다.
  pipe.on('error', () => process.exit(1));
  pipe.on('close', () => process.exit(0));
}

open();
