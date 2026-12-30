// 피클 모습(명세 19 §2). 앱의 `PickleLook` 과 같은 값이다.

export const LOOK_COLORS = ['green', 'blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'gray'] as const;
export const LOOK_SHAPES = [
  'ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
  'round', 'drop', 'bean', 'cloud', 'star', 'heart', 'square', 'flower',
] as const;
export const LOOK_MATERIALS = ['matte', 'jelly', 'knit', 'dots'] as const;
export type LookColor = (typeof LOOK_COLORS)[number];
export type LookShape = (typeof LOOK_SHAPES)[number];
export type LookMaterial = (typeof LOOK_MATERIALS)[number];

/** `null` 이 기본 모습이다. */
export type PickleLook = { kind: 'plain'; color: LookColor } | { kind: 'shape'; shape: LookShape; color: LookColor; material: LookMaterial } | null;

/** `PUT /v1/pickle/look`. */
export interface PickleLookRequest {
  look: PickleLook;
}
