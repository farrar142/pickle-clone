// 공인 유니캐스트만 통과시키는 주소 판정. 거절 목록은 IANA 특수 용도 주소 등록부를 따른다.
import { BlockList, isIP } from 'node:net';

const v4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // 이 망
  ['10.0.0.0', 8], // 사설
  ['100.64.0.0', 10], // CGNAT leak-guard:allow (RFC 6598 표준 대역)
  ['127.0.0.0', 8], // 루프백
  ['169.254.0.0', 16], // 링크 로컬(클라우드 메타데이터 포함)
  ['172.16.0.0', 12], // 사설
  ['192.0.0.0', 24], // IETF 프로토콜
  ['192.0.2.0', 24], // 문서용
  ['192.88.99.0', 24], // 6to4 중계
  ['192.168.0.0', 16], // 사설
  ['198.18.0.0', 15], // 성능 시험
  ['198.51.100.0', 24], // 문서용
  ['203.0.113.0', 24], // 문서용
  ['224.0.0.0', 4], // 멀티캐스트
  ['240.0.0.0', 4], // 예약·브로드캐스트
  ['168.63.129.16', 32], // 클라우드 안에서만 닿는 플랫폼 주소
] as const) v4.addSubnet(net, prefix, 'ipv4');

// IPv6 는 전역 유니캐스트(2000::/3)만 받고 그 안의 특수 대역을 뺀다. 루프백·링크 로컬·ULA·멀티캐스트·IPv4 매핑·NAT64 는 그 밖이다.
const v6Global = new BlockList();
v6Global.addSubnet('2000::', 3, 'ipv6');
const v6Special = new BlockList();
for (const [net, prefix] of [
  ['2001::', 23], // IETF 프로토콜(Teredo 포함)
  ['2001:db8::', 32], // 문서용
  ['2002::', 16], // 6to4(IPv4 를 품는다)
  ['3fff::', 20], // 문서용
] as const) v6Special.addSubnet(net, prefix, 'ipv6');

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !v4.check(address, 'ipv4');
    case 6:
      return !address.includes('%') && v6Global.check(address, 'ipv6') && !v6Special.check(address, 'ipv6');
    default:
      return false;
  }
}
