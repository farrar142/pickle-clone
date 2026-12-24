import { describe, expect, it } from 'vitest';
import { qrLines } from '../src/app/qr.js';

describe('등록 QR', () => {
  it('16자 코드는 콘솔에 들어가는 가장 작은 QR(21칸)이다', () => {
    const lines = qrLines('ABCDEFGHJKLMNPQR');
    expect(lines).toHaveLength(21 + 4);
    expect(lines.every((l) => l.endsWith('\x1b[0m'))).toBe(true);
    // 왼쪽 위 위치 표시의 첫 줄: 흰 둘레 둘, 검정 일곱.
    expect(lines[2]!.startsWith('\x1b[47m  '.repeat(2) + '\x1b[40m  '.repeat(7) + '\x1b[47m  ')).toBe(true);
  });
});
