import { describe, expect, it } from 'vitest';
import { availableProviders, loadConnectSettings } from '../src/connect.js';

describe('연결 기능 설정', () => {
  it('기본은 꺼짐: 연결할 수 있는 서비스가 없다', () => {
    expect(availableProviders(loadConnectSettings({ GOOGLE_CLIENT_ID: 'id', VAULT_GATE_URL: 'http://gate' }))).toEqual([]);
  });
  it('켜도 비밀 보관이 없으면 꺼짐', () => {
    expect(availableProviders(loadConnectSettings({ CONNECTIONS_ENABLED: '1', GOOGLE_CLIENT_ID: 'id' }))).toEqual([]);
  });
  it('켜고 자격이 있는 서비스만 낸다. 빈 주소는 기본 주소다', () => {
    const s = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', GOOGLE_CLIENT_ID: 'id', GOOGLE_TOKEN_URL: '' });
    expect(availableProviders(s)).toEqual(['google']);
    expect(s.google!.tokenUrl).toBe('https://oauth2.googleapis.com/token');
    expect(s.personalDataProviders).toEqual(['local']);
  });
});
