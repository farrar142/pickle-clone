// 시험용 그림 제공자(명세 18 §4): 외부 호출 없이 단색 PNG 를 낸다.
import { crc32, deflateSync } from 'node:zlib';
import type { ImageGenerator } from '../types.js';

export const STUB_IMAGE_MARK = '실제 그림이 아니에요(그림 만들기 연결 전 시험용)';

const SIDE = 256;
const COLOR = [0x8f, 0xb8, 0x6a];

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function solidPng(): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SIDE, 0);
  head.writeUInt32BE(SIDE, 4);
  head.set([8, 2], 8); // 8비트 RGB
  const row = Buffer.from([0, ...Array.from({ length: SIDE }, () => COLOR).flat()]);
  const pixels = Buffer.concat(Array.from({ length: SIDE }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const solid = async () => ({ bytes: solidPng(), mime: 'image/png' });

export const imageStub = (): ImageGenerator => ({ stub: true, generate: solid, edit: solid });
