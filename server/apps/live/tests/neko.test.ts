import { describe, expect, it } from 'vitest';
import { nekoSignaling } from '../src/neko.js';
import { stripDataChannel } from '../src/sdp.js';
import { startupAddresses } from '../src/server.js';
import { fakeNeko, Inbox } from './fakes.js';

const sdp = [
  'v=0',
  'a=group:BUNDLE 0 1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=mid:0',
  'a=candidate:1 1 udp 2130706431 192.0.2.10 8081 typ host',
  'a=candidate:2 1 udp 1694498815 198.51.100.7 8081 typ srflx raddr 0.0.0.0 rport 8081',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  'a=mid:1',
  'a=sctp-port:5000',
  '',
].join('\r\n');

describe('SDP·후보', () => {
  it('m=application 과 BUNDLE 의 그 mid 를 지운다', () => {
    const out = stripDataChannel(sdp);
    expect(out).not.toMatch(/m=application|sctp|a=mid:1/);
    expect(out).toContain('a=group:BUNDLE 0\r\n');
    expect(out).toContain('m=video');
    expect(stripDataChannel(out)).toBe(out);
  });

  it('neko 의 offer·다시 협상·answer 에서 지우고, typ host 만 넘기고, 그 밖의 말은 버린다', async () => {
    const neko = await fakeNeko();
    const got = new Inbox<[string, string]>();
    const session = await nekoSignaling.connect(neko.connection, {
      offer: (s) => got.push(['offer', s]),
      candidate: (c) => got.push(['candidate', c.candidate]),
      closed: () => got.push(['closed', '']),
    });
    await neko.got.next((e) => e.event === 'control/request');
    neko.send(1, 'signal/provide', { sdp, iceservers: [{ urls: ['stun:stun.example.test'] }] });
    neko.send(1, 'clipboard/updated', { text: 'secret' });
    neko.send(1, 'system/init', {});
    neko.send(1, 'signal/candidate', { candidate: 'candidate:2 1 udp 1 198.51.100.7 8081 typ srflx' });
    neko.send(1, 'signal/candidate', { candidate: 'candidate:1 1 udp 1 192.0.2.10 8081 typ host' });
    neko.send(1, 'signal/offer', { sdp });
    await got.next(() => got.all.length === 3);
    expect(got.all.map(([kind]) => kind)).toEqual(['offer', 'candidate', 'offer']);
    for (const [, value] of got.all) expect(value).not.toMatch(/m=application|srflx/);

    session.answer(sdp);
    const answer = await neko.got.next((e) => e.event === 'signal/answer');
    expect(answer.payload!.sdp).not.toContain('m=application');
    await session.close();
    await neko.got.next((e) => e.event === 'logout');
    expect(got.all.some(([kind]) => kind === 'closed')).toBe(false);
    neko.close();
  });
});

it('뜬 뒤에 붙는 네트워크의 주소는 받는 목록에 없다', () => {
  const info = (address: string) => ({ address, netmask: '', family: 'IPv4' as const, mac: '', internal: false, cidr: null });
  expect([...startupAddresses({ lo: [info('127.0.0.1')], eth0: [info('192.0.2.2')] })]).toEqual(['127.0.0.1', '192.0.2.2']);
});
