import { describe, expect, it } from 'vitest';
import { parseCidr, pickSubnet } from '../src/subnet.js';

describe('pickSubnet', () => {
  const pool = '10.240.0.0/16';
  it('풀의 첫 /24 부터 고른다', () => {
    expect(pickSubnet(pool, [])).toEqual({ subnet: '10.240.0.0/24', gateway: '10.240.0.1' });
  });
  it('쓰는 대역은 건너뛴다(어떤 크기로 겹쳐도)', () => {
    expect(pickSubnet(pool, ['10.240.0.0/24', '10.240.1.0/24'])?.subnet).toBe('10.240.2.0/24');
    expect(pickSubnet(pool, ['10.240.0.0/23'])?.subnet).toBe('10.240.2.0/24');
    expect(pickSubnet(pool, ['10.240.0.0/16'])).toBeNull();
    expect(pickSubnet(pool, ['10.240.5.128/25'])?.subnet).toBe('10.240.0.0/24');
  });
  it('풀 밖·IPv6 대역은 신경 쓰지 않는다', () => {
    expect(pickSubnet(pool, ['172.17.0.0/16', '10.0.0.0/16', 'fd00::/64'])?.subnet).toBe('10.240.0.0/24');
  });
  it('풀이 다 차면 null', () => {
    const used = Array.from({ length: 256 }, (_, i) => `10.240.${i}.0/24`);
    expect(pickSubnet(pool, used)).toBeNull();
    expect(pickSubnet(pool, used.slice(0, 255))?.subnet).toBe('10.240.255.0/24');
  });
  it('풀이 /24 보다 작으면 거부', () => {
    expect(() => pickSubnet('10.240.0.0/25', [])).toThrow();
    expect(() => parseCidr('nope')).toThrow();
  });

  it('방금 준 대역의 다음부터 고르고 끝에서는 처음으로 돌아온다', () => {
    expect(pickSubnet(pool, [], '10.240.0.0/24')?.subnet).toBe('10.240.1.0/24');
    expect(pickSubnet(pool, [], '10.240.255.0/24')?.subnet).toBe('10.240.0.0/24');
  });
});
