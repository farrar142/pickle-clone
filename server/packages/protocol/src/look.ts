// 피클 모습(명세 19 §2). 앱의 `PickleLook` 과 같은 값이다.

export const LOOK_COLORS = ['green', 'blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'gray', 'brown', 'indigo', 'teal', 'olive', 'sky', 'mint', 'beige', 'lavender', 'lightpink', 'lightblue', 'grass'] as const;
export const LOOK_SHAPES = [
  'ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
  'round', 'drop', 'bean', 'cloud', 'star', 'heart', 'square', 'flower',
] as const;
export const LOOK_MATERIALS = ['matte', 'jelly', 'knit', 'dots', 'clay', 'metal', 'fuzz', 'wool', 'balloon', 'glow', 'ice', 'gem'] as const;
export type LookColor = (typeof LOOK_COLORS)[number];
export type LookShape = (typeof LOOK_SHAPES)[number];
export type LookMaterial = (typeof LOOK_MATERIALS)[number];

/** `null` 이 기본 모습이다. */
export type PickleLook = { kind: 'plain'; color: LookColor } | { kind: 'shape'; shape: LookShape; color: LookColor; material: LookMaterial } | null;

const pick = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

/** `PUT` 의 값을 읽는다. 목록 밖 값이나 모르는 키가 있으면 undefined. */
export function parsePickleLook(v: unknown): PickleLook | undefined {
  if (v === null) return null;
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort().join();
  if (!pick(LOOK_COLORS, o.color)) return undefined;
  if (o.kind === 'plain') return keys === 'color,kind' ? { kind: 'plain', color: o.color } : undefined;
  if (o.kind !== 'shape' || keys !== 'color,kind,material,shape' || !pick(LOOK_SHAPES, o.shape) || !pick(LOOK_MATERIALS, o.material)) return undefined;
  return { kind: 'shape', shape: o.shape, color: o.color, material: o.material };
}

/** `PUT /v1/pickle/look`. */
export interface PickleLookRequest {
  look: PickleLook;
}
