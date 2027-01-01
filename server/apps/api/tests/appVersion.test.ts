import { describe, expect, it } from 'vitest';
import { createHarness } from './helpers.js';

describe('GET /v1/app-version', () => {
  it('설정이 없으면 최소 판이 없고, 있으면 플랫폼마다 준다', async () => {
    const off = await createHarness();
    const none = await off.app.inject({ method: 'GET', url: '/v1/app-version?platform=android' });
    expect(none.json()).toEqual({ minVersion: null, updateUrl: off.config.appDownloadUrl });
    await off.close();

    const on = await createHarness({ minAppVersion: { android: '0.1.20', ios: '0.2.0' }, iosAppDownloadUrl: 'https://example.com/ios' });
    const android = await on.app.inject({ method: 'GET', url: '/v1/app-version?platform=android' });
    expect(android.json()).toMatchObject({ minVersion: '0.1.20' });
    const ios = await on.app.inject({ method: 'GET', url: '/v1/app-version?platform=ios' });
    expect(ios.json()).toEqual({ minVersion: '0.2.0', updateUrl: 'https://example.com/ios' });
    await on.close();
  });
});
