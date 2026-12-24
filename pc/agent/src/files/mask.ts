// 모델에 가는 출력의 가리기(명세 08 §9·§14). 승인 대상 입력에는 쓰지 않는다.
import { MASK, Redactor } from '@pickle/computer/redact';

const PATTERNS: readonly RegExp[] = [
  // 끝줄이 잘렸으면 끝까지 가린다.
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

const cards = new Redactor();

/** 개인 열쇠 머리말·토큰 꼴·카드 번호를 가린다. 꼴이 없는 비밀은 모른다. */
export function maskOutput(text: string): string {
  return cards.redact(
    PATTERNS.reduce((out, pattern) => out.replace(pattern, MASK), text),
    { live: [], domain: null },
  );
}
