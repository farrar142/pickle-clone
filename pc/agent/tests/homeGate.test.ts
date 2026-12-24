import { describe, expect, it } from 'vitest';
import { homeGate } from '../src/homeGate.js';

describe('집 안 주소 문', () => {
  const resolve = async (host: string): Promise<string[]> => {
    if (host === 'gone.example.test') throw new Error('no such host');
    return host === 'inside.example.test' ? ['192.168.0.7'] : ['203.0.113.9'];
  };

  it('집 안 주소·집 안으로 풀리는 이름은 막고, 밖과 풀리지 않는 이름은 보낸다', async () => {
    const held: string[] = [];
    const gate = homeGate({ resolve, onHeld: (url, reason) => held.push(reason) });
    const urls = ['http://127.0.0.1/', 'http://router/', 'https://inside.example.test/', 'https://outside.example.test/', 'https://gone.example.test/'];
    expect(await Promise.all(urls.map((url) => gate({ url })))).toEqual([false, false, false, true, true]);
    expect(held.sort()).toEqual(['address', 'name', 'resolved']);
  });

  it('승인받은 주소는 보낸다', async () => {
    const gate = homeGate({ resolve, allowed: (url) => url === 'http://router/' });
    expect(await gate({ url: 'http://router/' })).toBe(true);
  });
});
