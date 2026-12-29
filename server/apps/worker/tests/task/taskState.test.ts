import { describe, expect, it } from 'vitest';
import { canTransition, isTerminal, type TaskStatus } from '@pickle/core/task/taskState.js';

const ALL: TaskStatus[] = ['queued', 'provisioning', 'running', 'awaiting_permission', 'succeeded', 'failed'];
const ALLOWED = new Set(['queued>provisioning', 'queued>failed', 'queued>succeeded', 'provisioning>succeeded', 'provisioning>running', 'provisioning>failed', 'provisioning>queued', 'provisioning>awaiting_permission', 'running>succeeded', 'running>failed', 'running>awaiting_permission', 'running>queued', 'awaiting_permission>running', 'awaiting_permission>provisioning', 'awaiting_permission>succeeded', 'awaiting_permission>failed']);

describe('작업 상태 기계', () => {
  it('명세 §8 의 전이만 허용한다(나머지 전부 거부)', () => {
    for (const from of ALL) for (const to of ALL) expect(canTransition(from, to), `${from}>${to}`).toBe(ALLOWED.has(`${from}>${to}`));
  });
  it('끝난 상태(succeeded·failed)에서는 어디로도 못 간다', () => {
    expect(ALL.filter(isTerminal)).toEqual(['succeeded', 'failed']);
  });
});
