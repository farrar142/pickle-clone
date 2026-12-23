import { describe, expect, it } from 'vitest';
import { availableProviders, loadConnectSettings, naverEmail } from '../src/connect.js';

describe('연결 기능 설정', () => {
  it('기본은 꺼짐: 연결할 수 있는 서비스가 없다', () => {
    expect(availableProviders(loadConnectSettings({ GOOGLE_CLIENT_ID: 'id', VAULT_GATE_URL: 'http://gate' }))).toEqual([]);
  });
  it('켜도 비밀 보관이 없으면 꺼짐', () => {
    expect(availableProviders(loadConnectSettings({ CONNECTIONS_ENABLED: '1', GOOGLE_CLIENT_ID: 'id' }))).toEqual([]);
  });
  it('켜고 자격이 있는 서비스만 낸다. 빈 주소는 기본 주소다', () => {
    const s = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', GOOGLE_CLIENT_ID: 'id', GOOGLE_TOKEN_URL: '' });
    expect(availableProviders(s)).toEqual(['google', 'naver']);
    expect(s.google!.tokenUrl).toBe('https://oauth2.googleapis.com/token');
    expect(s.personalDataProviders).toEqual(['local']);
  });
  it('평문 IMAP 은 DEV_IMAP_ALLOW 가 있고 네이버 주소가 아닐 때만', () => {
    const imap = (env: Record<string, string>) => loadConnectSettings(env).naverImap;
    expect(imap({})).toEqual({ host: 'imap.naver.com', port: 993, plain: false });
    expect(imap({ DEV_IMAP_ALLOW: '1' }).plain).toBe(false);
    expect(imap({ NAVER_IMAP_HOST: 'dev-imap' }).plain).toBe(false);
    expect(imap({ DEV_IMAP_ALLOW: '1', NAVER_IMAP_HOST: 'dev-imap', NAVER_IMAP_PORT: '8143' })).toEqual({ host: 'dev-imap', port: 8143, plain: true });
  });
  it('네이버 아이디나 주소만 받는다', () => {
    expect(naverEmail(' My.Id ')).toBe('my.id@naver.com');
    expect(naverEmail('me@naver.com')).toBe('me@naver.com');
    for (const bad of ['me@example.com', 'me@naver.com@x', '', 'a b']) expect(naverEmail(bad)).toBeNull();
  });
});
