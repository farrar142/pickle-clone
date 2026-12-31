import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from '@pickle/core/base/config.js';

const env = { REDIS_URL: 'redis://r', LAUNCHER_URL: 'http://launcher:8090', LIVE_PUBLIC_URL: 'https://live.example.test' };

describe('작업 컴퓨터 끄기', () => {
  it('COMPUTER_ENABLED=0 이면 launcher 와 직접 조작이 없다', () => {
    expect(loadWorkerConfig({ ...env, COMPUTER_ENABLED: '0' })).toMatchObject({ launcherUrl: null, live: null });
  });

  it('값이 없거나 비어 있으면 켜진다', () => {
    for (const COMPUTER_ENABLED of [undefined, '', '1']) {
      expect(loadWorkerConfig({ ...env, COMPUTER_ENABLED }).launcherUrl).toBe('http://launcher:8090');
    }
  });
});

describe('내 PC 끄기', () => {
  it('PC_ENABLED=0 일 때만 꺼지고, 옛 계정 목록은 보지 않는다', () => {
    const old = { PC_USER_IDS: 'u1', PC_SCREEN_USER_IDS: '' };
    for (const PC_ENABLED of [undefined, '', '1']) {
      expect(loadWorkerConfig({ ...env, ...old, PC_ENABLED }).pcEnabled).toBe(true);
    }
    expect(loadWorkerConfig({ ...env, ...old, PC_ENABLED: '0' }).pcEnabled).toBe(false);
  });
});
