/** 열지 못한 까닭. 응답에는 이 값만 싣는다. */
export type ExtractCode = 'broken' | 'encrypted' | 'too_big' | 'unsafe' | 'unsupported';

export class ExtractFailure extends Error {
  constructor(readonly code: ExtractCode) {
    super(code);
  }
}
