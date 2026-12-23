import { describe, expect, it } from 'vitest';
import { BACK_PROMOTE_MS, createGate, type CallPriority } from '../src/ollama.js';
import { buildSystemPrompt } from '../src/prompt.js';

async function order(waits: Array<[string, CallPriority, number]>): Promise<string[]> {
  let clock = 0;
  const acquire = createGate(1, () => clock);
  const first = await acquire('normal', undefined);
  const out: string[] = [];
  const all = waits.map(([name, priority, at]) => {
    clock = at;
    return acquire(priority, undefined).then((release) => {
      out.push(name);
      release();
    });
  });
  first();
  await Promise.all(all);
  return out;
}

describe('로컬 모델 줄', () => {
  it('급함, 보통, 뒤 순서로 나간다', async () => {
    expect(await order([['뒤', 'back', 0], ['보통', 'normal', 1], ['급함', 'urgent', 2]])).toEqual(['급함', '보통', '뒤']);
  });

  it('30분 기다린 뒤는 보통의 끝으로 올라 그 뒤에 온 보통보다 먼저 나간다', async () => {
    expect(await order([['뒤', 'back', 0], ['앞선 보통', 'normal', 1], ['늦은 보통', 'normal', BACK_PROMOTE_MS]])).toEqual(['앞선 보통', '뒤', '늦은 보통']);
  });
});

describe('연결된 것', () => {
  const prompt = (connected?: { mail?: boolean; calendar?: boolean; reminder?: boolean }) => buildSystemPrompt({ userName: 'a', pickleName: 'b', ...(connected ? { connected } : {}) });
  it('연결된 것만 「아직 연결되어 있지 않으니」 목록에서 빠진다', () => {
    expect(prompt()).toContain('메일·일정·캘린더·알림·전화·결제·예약은 아직');
    expect(prompt({ mail: true, reminder: true })).toContain('일정·캘린더·전화·결제·예약은 아직');
  });
});
