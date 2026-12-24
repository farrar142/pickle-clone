// 크롬이 띄우는 native host. 판정 없이 옮기기만 한다: stdin/stdout(native messaging) ↔ PC 프로그램의 pipe.
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import type { BridgeConfig } from './bridge.js';
import { frame, frameReader, split } from './framing.js';

const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as BridgeConfig;
const pipe = connect(config.pipe, () => {
  pipe.write(`${config.token}\n`);
  process.stdin.on('data', frameReader((json) => pipe.write(`${json}\n`)));
});
pipe.setEncoding('utf8');
let buffer = '';
pipe.on('data', (chunk: string) => {
  buffer += chunk;
  for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
    for (const part of split(buffer.slice(0, end))) process.stdout.write(frame(part));
    buffer = buffer.slice(end + 1);
  }
});
// 어느 쪽이 끊겨도 끝난다. 확장이 다시 띄운다.
pipe.on('error', () => process.exit(1));
pipe.on('close', () => process.exit(0));
process.stdin.on('end', () => process.exit(0));
