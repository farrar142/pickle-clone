// 등록 코드의 QR(명세 08 §5). 앱이 찍어 코드 칸을 채운다. 서버에는 가지 않는다.
import qrcode from 'qrcode-generator';

export const QR_PREFIX = 'PICKLE:';
/** 둘레의 흰 칸. */
const MARGIN = 2;
// 콘솔 글꼴에 따라 네모 글자의 폭이 달라, 바탕색을 칠한 빈칸 둘을 한 칸으로 쓴다.
const WHITE = '\x1b[47m  ';
const BLACK = '\x1b[40m  ';

export function qrLines(code: string): string[] {
  const qr = qrcode(0, 'L');
  qr.addData(`${QR_PREFIX}${code}`, 'Alphanumeric');
  qr.make();
  const size = qr.getModuleCount();
  const dark = (row: number, column: number): boolean => row >= 0 && column >= 0 && row < size && column < size && qr.isDark(row, column);
  return Array.from({ length: size + 2 * MARGIN }, (_, y) => `${Array.from({ length: size + 2 * MARGIN }, (_, x) => (dark(y - MARGIN, x - MARGIN) ? BLACK : WHITE)).join('')}\x1b[0m`);
}
