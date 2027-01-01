import { randomInt } from 'node:crypto';

const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** 보관 기록의 이름. */
export const recordName = (prefix: 'CONN' | 'FIN' = 'CONN'): string => `${prefix}_${Array.from({ length: 8 }, () => NAME_CHARS[randomInt(NAME_CHARS.length)]).join('')}`;
