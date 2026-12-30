// 시험용 읽기 제공자(명세 18 §4): 파일을 읽지 않는다.
import type { MediaReader } from '../types.js';

export const STUB_READ_MARK = '시험용 결과. 파일 내용을 읽지 않았습니다';

export const readerStub = (): MediaReader => ({ stub: true, read: async () => ({ text: STUB_READ_MARK }) });
