// 작업 카드의 `plan`(명세 20 §4). 채운 구간은 줄지 않고, 계획이 바뀌면 남은 길이만 다시 나눈다.
import type { TaskPlan } from '@pickle/events';

const MIN_STEPS = 2;
const MAX_STEPS = 5;
const LENGTH = 100;

export type PlanResult = { ok: true; plan: TaskPlan; text: string } | { ok: false; text: string };

/** 「3단계 중 1단계 끝」. */
export const planText = (p: TaskPlan): string => `${p.segments.length}단계 중 ${p.done}단계 끝`;

/** 길이를 `n` 구간으로 나눈다. 나머지는 마지막 구간에 준다. */
const split = (length: number, n: number): number[] => {
  const each = Math.floor(length / n);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? length - each * (n - 1) : each));
};

/** `report_progress` 의 입력을 반영한다. 다시 선언할 때의 `plan` 은 아직 안 끝난 단계다. */
export function reportProgress(prev: TaskPlan | undefined, input: unknown): PlanResult {
  const { plan, done } = (input ?? {}) as { plan?: unknown; done?: unknown };
  // 모델은 done 만 알리면서 빈 plan 을 함께 보내기도 한다. 빈 것은 없는 것이다.
  const listed = Array.isArray(plan) ? plan.filter((s) => typeof s === 'string' && s.trim() !== '') : [];
  const names = listed.length > 0 ? listed : undefined;
  const count = typeof done === 'number' && Number.isInteger(done) && done > 0 ? done : 0;
  if (!prev && !names) return { ok: false, text: '선언한 단계가 없다. plan 으로 먼저 선언한다.' };
  const fill = (p: TaskPlan): TaskPlan => ({ segments: p.segments, done: Math.max(p.done, Math.min(count, p.segments.length)) });
  // 있던 계획이면 끝난 단계를 먼저 채우고 남은 것을 다시 나눈다.
  let next = prev ? fill(prev) : undefined;
  if (names) {
    const filled = next?.segments.slice(0, next.done) ?? [];
    const total = filled.length + names.length;
    const left = LENGTH - filled.reduce((a, b) => a + b, 0);
    if (total < MIN_STEPS || total > MAX_STEPS || left === 0) {
      return { ok: false, text: `단계는 끝난 것을 합쳐 ${MIN_STEPS}~${MAX_STEPS}개다. 모두 끝난 뒤에는 다시 선언하지 않는다.` };
    }
    next = { segments: [...filled, ...split(left, names.length)], done: filled.length };
    if (!prev) next = fill(next);
  }
  return { ok: true, plan: next!, text: planText(next!) };
}
