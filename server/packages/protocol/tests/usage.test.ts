import { describe, expect, it } from 'vitest';
import { energyOf, loadUsageSettings, nextUsageReset } from '../src/usage.js';

const at = (iso: string) => new Date(iso);

describe('에너지', () => {
  const usage = { inputTokens: 1_000, outputTokens: 10, cacheReadTokens: 600, cacheWriteTokens: 200 };

  it('캐시분을 뺀 입력 + 1.25 쓰기 + 0.1 읽기 + 5 출력에 모델 가중치를 곱한다', () => {
    const { weights } = loadUsageSettings({});
    expect(energyOf(usage, 'claude-haiku-5', 'light', weights)).toBe(200 + 250 + 60 + 50);
    expect(energyOf(usage, 'claude-sonnet-5', 'light', weights)).toBe(560 * 3);
    expect(energyOf(usage, 'claude-opus-5', 'main', weights)).toBe(560 * 5);
    expect(energyOf(usage, 'qwen', 'light', weights)).toBe(560);
    expect(energyOf(usage, 'qwen', 'main', weights)).toBe(560 * 3);
  });

  it('모르는 값은 0 이고 캐시 아닌 입력은 음수가 되지 않는다', () => {
    const { weights } = loadUsageSettings({ USAGE_MODEL_WEIGHTS: 'haiku=2, opus=x' });
    expect(energyOf({ inputTokens: null, outputTokens: 2, cacheReadTokens: 100, cacheWriteTokens: null }, 'haiku', 'main', weights)).toBe((10 + 10) * 2);
    expect(weights.opus).toBe(5);
  });

  it('환경값: 0 은 끔, 비거나 틀리면 처음 값', () => {
    expect(loadUsageSettings({ USAGE_DAILY_UNITS: '0' }).dailyUnits).toBe(0);
    expect(loadUsageSettings({ USAGE_DAILY_UNITS: ' ' }).dailyUnits).toBe(10_000_000);
    expect(loadUsageSettings({ USAGE_DAILY_UNITS: '-1' }).dailyUnits).toBe(10_000_000);
  });
});

describe('초기화 때', () => {
  it('그 시간대의 다음 04:00', () => {
    expect(nextUsageReset(at('2026-12-30T18:59:00Z'), 'Asia/Seoul')).toEqual(at('2026-12-30T19:00:00Z'));
    expect(nextUsageReset(at('2026-12-30T19:00:00Z'), 'Asia/Seoul')).toEqual(at('2026-12-31T19:00:00Z'));
  });

  it('시간대를 바꿔도 앞 창에서 20시간 안에는 새 창이 끝나지 않는다', () => {
    const previous = at('2026-12-30T19:00:00Z'); // 서울 04:00
    // UTC 의 04:00 은 9시간 뒤라 건너뛰고 그다음 날이다.
    expect(nextUsageReset(at('2026-12-30T19:00:01Z'), 'UTC', previous)).toEqual(at('2027-01-01T04:00:00Z'));
  });
});
