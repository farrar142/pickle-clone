/** native messaging 한 칸: 4바이트 길이(호스트 바이트 순서, x86·arm 은 LE) + UTF-8 JSON. */
export function frame(json: string): Buffer {
  const body = Buffer.from(json, 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

export function frameReader(onJson: (json: string) => void): (chunk: Buffer) => void {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (buffer.length < 4 + length) return;
      onJson(buffer.subarray(4, 4 + length).toString('utf8'));
      buffer = buffer.subarray(4 + length);
    }
  };
}

/** host → 확장 메시지는 1MB 까지다. 넘으면 `{part, last}` 로 나눈다. UTF-8 3바이트 × JSON 이스케이프를 넉넉히 본다. */
export const PART_CHARS = 150_000;

export function split(json: string): string[] {
  if (json.length <= PART_CHARS) return [json];
  const count = Math.ceil(json.length / PART_CHARS);
  return Array.from({ length: count }, (_, i) => JSON.stringify({ part: json.slice(i * PART_CHARS, (i + 1) * PART_CHARS), last: i === count - 1 }));
}
