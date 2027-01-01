import { describe, expect, it } from 'vitest';
import { loadConnectSettings } from '../src/connect.js';

describe('연결한 계정을 읽는 건수 상한', () => {
  it('설정이 없거나 틀리면 기본값이고, 넣은 값을 쓴다', () => {
    expect(loadConnectSettings({}).read).toMatchObject({ inbox: 2000, sent: 500, events: 2000, catchup: 500 });
    expect(loadConnectSettings({ CONNECT_READ_INBOX: '30', CONNECT_READ_SENT: '-1' }).read).toMatchObject({ inbox: 30, sent: 500 });
  });
});
