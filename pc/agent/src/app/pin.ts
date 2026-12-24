// 셀프 서버의 인증서 고정(명세 08 §16). 자체 서명 인증서라 발급 기관·주소 이름 대신 지문만 본다.
import { createHash } from 'node:crypto';
import { connect, type TLSSocket } from 'node:tls';
import { Agent, buildConnector, fetch, getGlobalDispatcher, setGlobalDispatcher, WebSocket } from 'undici';

/** 인증서(DER) SHA-256 의 앞 16자. 서버의 `logs setup` 이 찍는 값과 같다. */
export const fingerprintOf = (der: Buffer): string => createHash('sha256').update(der).digest('hex').slice(0, 16).toUpperCase();

export const showFingerprint = (pin: string): string => pin.match(/.{4}/g)!.join(' ');

/** 그 서버가 보통의 검사를 지나면 null, 아니면 내는 인증서의 지문. 요청은 보내지 않는다. */
export function probeCertificate(baseUrl: string, timeoutMs = 10_000): Promise<string | null> {
  const { protocol, hostname, port } = new URL(baseUrl);
  if (protocol !== 'https:') return Promise.resolve(null);
  const host = hostname.replace(/^\[|\]$/g, '');
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port: Number(port || 443), rejectUnauthorized: false, ...(/^[\d.]+$|:/.test(host) ? {} : { servername: host }) }, () => {
      const trusted = socket.authorized;
      const { raw } = socket.getPeerCertificate();
      socket.end();
      resolve(trusted ? null : fingerprintOf(raw));
    });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error('서버에 닿지 않아요.')));
    socket.on('error', reject);
  });
}

const plain = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
const system = getGlobalDispatcher();

/**
 * 이 프로세스의 모든 HTTP·WebSocket 이 이 지문의 서버에만 붙는다. 다르면 아무것도 보내지 않는다.
 * 지문이 없으면 보통의 검사로 되돌린다.
 */
export function pinServer(pin: string | undefined): void {
  if (!pin) {
    setGlobalDispatcher(system);
    Object.assign(globalThis, plain);
    return;
  }
  const tls = buildConnector({ rejectUnauthorized: false, maxCachedSessions: 0 });
  setGlobalDispatcher(
    new Agent({
      connect: (options, callback) => {
        if (options.protocol !== 'https:') return callback(new Error('고정한 서버는 https 로만 붙어요.'), null);
        tls(options, (error, socket) => {
          if (error) return callback(error, null);
          const certificate = (socket as TLSSocket).getPeerCertificate().raw;
          if (certificate && fingerprintOf(certificate) === pin) return callback(null, socket!);
          socket!.destroy();
          callback(new Error('인증서 지문이 달라요.'), null);
        });
      },
    }),
  );
  // Node 에 든 undici 와 버전이 달라도 위의 설정을 따르게 한다.
  Object.assign(globalThis, { fetch, WebSocket });
}
