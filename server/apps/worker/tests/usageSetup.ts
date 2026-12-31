import { onUnmeteredCall } from '@pickle/agent';
import { afterEach, expect } from 'vitest';

// 모델 호출은 청구할 사용자 안에서 하거나 withoutUsage 로 「안 쓴다」를 밝힌다.
const unmetered: (string | null)[] = [];
onUnmeteredCall((purpose) => void unmetered.push(purpose));

afterEach(() => {
  expect(unmetered.splice(0), '사용량 문맥 없이 부른 모델 호출').toEqual([]);
});
