// 기록 저장소의 버킷·객체 이름(프로토콜 형식 4, `log.rs`·`binding.rs`).
import { createHash } from 'node:crypto';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export const logPrefix = (keyId: string): string => sha256(`pickle.secure.v4.log-prefix\n${keyId}`).slice(0, 32);

/** buckets = 1 일 때의 두 버킷 */
export function logBuckets(name: string): { numbered: string; hashed: string } {
  const numbered = `${name}-0000`;
  return { numbered, hashed: `${sha256(`pickle.secure.v4.log-bucket-name\n${numbered}`).slice(0, 8)}-${numbered}` };
}
