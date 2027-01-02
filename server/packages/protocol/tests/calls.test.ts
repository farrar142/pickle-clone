import { describe, expect, it } from 'vitest';
import { loadCallSettings } from '../src/index.js';

const full = {
  CALLS_ENABLED: '1',
  LIVEKIT_PUBLIC_URL: 'wss://lk.example',
  LIVEKIT_URL: 'http://livekit:7880',
  LIVEKIT_API_KEY: 'k',
  LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice:8000/',
  VOICE_API_TOKEN: 't',
};

describe('loadCallSettings', () => {
  it('비어 있으면 모두 꺼짐이고 기본값이 있다', () => {
    expect(loadCallSettings({})).toEqual({ enabled: false, maxConcurrent: Infinity, maxMinutes: null, startsPerMinute: null, livekit: null, gateway: null, phoneLine: 'off', phoneSip: null, phonePlan: { monthlyMinutes: 50, perDay: 3, planName: null, lines: 2, billingAnchor: null }, phoneInvalid: [], phoneStubToken: null, devVoice: false, ttsProvider: 'edge' });
  });

  it('실제 전화의 회선 수는 `PHONE_MAX_CONCURRENT` 다', () => {
    expect(loadCallSettings({ PHONE_MAX_CONCURRENT: '5', CALLS_MAX_CONCURRENT: '3' })).toMatchObject({ maxConcurrent: 3, phonePlan: { lines: 5 } });
    expect(loadCallSettings({ CALLS_MAX_MINUTES: '30', CALLS_STARTS_PER_MINUTE: '20' })).toMatchObject({ maxMinutes: 30, startsPerMinute: 20 });
    expect(loadCallSettings({ PHONE_MAX_CONCURRENT: '0' })).toMatchObject({ phonePlan: { lines: 2 }, phoneInvalid: [] });
  });

  it('값이 하나라도 빠지면 켜지 않고, 연습 전화도 꺼진다', () => {
    expect(loadCallSettings({ ...full, LIVEKIT_API_SECRET: '', PHONE_LINE: 'practice' })).toMatchObject({ enabled: false, phoneLine: 'off' });
  });

  it('개발용 받는 화면 토큰은 stub 이고 허용했을 때만', () => {
    const env = { ...full, PHONE_STUB_TOKEN: 'x', PHONE_STUB_ALLOW: '1' };
    expect(loadCallSettings({ ...env, PHONE_LINE: 'stub' })).toMatchObject({ enabled: true, phoneLine: 'stub', phoneStubToken: 'x', gateway: { url: 'http://voice:8000' } });
    expect(loadCallSettings({ ...env, PHONE_LINE: 'practice' }).phoneStubToken).toBeNull();
    expect(loadCallSettings({ ...env, PHONE_LINE: 'real', VOICE_TTS_PROVIDER: 'mac' })).toMatchObject({ phoneLine: 'off', ttsProvider: 'mac' });
  });
});
