// 연습 전화 걸기: `phone_call` 도구, 허락 카드, `phone` 큐, 하루 횟수, 정리(명세 07 §5·§8, #518).
import type { CallFeature, CallFeatureOptions } from './feature.js';

export function phoneFeature(opts: CallFeatureOptions): CallFeature {
  void opts;
  return { name: 'phone' };
}
