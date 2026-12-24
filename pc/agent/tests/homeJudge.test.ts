import type { JudgeQuery } from '@pickle/pc-protocol';
import { describe, expect, it } from 'vitest';
import { homeArrival } from '../src/homeGate.js';
import { createAddressJudge } from '../src/policy/addresses.js';

const judge = createAddressJudge({
  // 「허락한 일」은 집 안 주소로, 「새 사이트만」은 새 사이트로 물어 승인받았다.
  sites: { has: (taskId, origin, reason) => origin === 'http://nas.local' && (taskId === '허락한 일' || (taskId === '새 사이트만' && reason === 'new_site')) },
  resolve: async (host) => (host === 'inside.example' ? ['192.168.0.9'] : ['93.184.216.34']),
});
const open = (url: string, taskId = 't') => judge({ taskId, tool: 'browser_open', input: { url }, level: 'ask_when_needed', tainted: false, pcRead: false } as JudgeQuery);

describe('주소 판정', () => {
  it('집 안 주소와 집 안으로 풀리는 이름은 수준과 상관없이 묻는다', async () => {
    for (const url of ['http://localhost:3000/', 'http://nas.local/', 'https://inside.example/a']) {
      expect(await open(url)).toMatchObject({ kind: 'ask', reasons: ['local_address'] });
    }
    expect(await open('https://example.com/')).toEqual({ kind: 'run' });
  });

  it('승인은 그 일의 그 사이트에만 남는다', async () => {
    expect(await open('http://nas.local/b', '허락한 일')).toEqual({ kind: 'run' });
    expect(await open('http://nas.local:8080/', '허락한 일')).toMatchObject({ kind: 'ask' });
    expect(await open('http://nas.local/b')).toMatchObject({ kind: 'ask' });
  });

  it('새 사이트 승인은 집 안 주소 물음을 대신하지 않는다', async () => {
    expect(await open('http://nas.local/b', '새 사이트만')).toMatchObject({ kind: 'ask', reasons: ['local_address'] });
  });
});

describe('새 사이트', () => {
  const ask = (tainted: boolean, pcRead: boolean, url = 'https://example.com/a', taskId = 't') => judge({ taskId, tool: 'browser_open', input: { url }, level: 'ask_when_needed', tainted, pcRead } as JudgeQuery);

  it('웹도 PC 파일도 읽은 일만 주소 전체를 보이며 묻는다', async () => {
    expect(await ask(true, true)).toEqual({ kind: 'ask', reasons: ['new_site'], folder: 'https://example.com/a' });
    expect(await ask(true, false)).toEqual({ kind: 'run' });
    expect(await ask(false, true)).toEqual({ kind: 'run' });
    expect(await ask(true, true, 'http://nas.local/b', '허락한 일')).toEqual({ kind: 'run' });
    expect(await ask(true, true, 'http://localhost/')).toMatchObject({ reasons: ['local_address', 'new_site'] });
  });
});

describe('답의 실제 접속 주소', () => {
  it('이름 풀이와 달리 집 안에 접속했으면 막는다. 프록시의 주소는 보지 않는다', () => {
    const held: string[] = [];
    const arrived = homeArrival({ onHeld: (url) => held.push(url) });
    expect(arrived({ url: 'https://example.com/', address: '93.184.216.34', port: 443 })).toBe(true);
    expect(arrived({ url: 'https://example.com/', address: '127.0.0.1', port: 8888 })).toBe(true);
    expect(arrived({ url: 'https://rebound.example/', address: '127.0.0.1', port: 443 })).toBe(false);
    expect(arrived({ url: 'http://rebound.example:8080/', address: '[::1]', port: 8080 })).toBe(false);
    expect(held).toEqual(['https://rebound.example/', 'http://rebound.example:8080/']);
  });
});
