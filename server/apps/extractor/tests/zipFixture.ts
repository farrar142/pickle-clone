import { deflateRawSync } from 'node:zlib';

export interface Fixture {
  name: string | Uint8Array;
  data?: string | Uint8Array;
  /** 0 은 그대로, 8 은 deflate. */
  method?: 0 | 8;
  flags?: number;
  /** 머리에 거짓으로 적을 푼 크기. */
  claimed?: number;
  /** 유닉스 파일 모드(심볼릭 링크 0o120000). */
  mode?: number;
}

/** 시험용 zip. CRC 는 읽는 쪽이 보지 않아 0 으로 둔다. */
export function zipOf(files: Fixture[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = typeof f.name === 'string' ? Buffer.from(f.name) : Buffer.from(f.name);
    const data = Buffer.from(f.data ?? '');
    const method = f.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const size = f.claimed ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(f.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(3 << 8, 4);
    central.writeUInt16LE(f.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((f.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}
