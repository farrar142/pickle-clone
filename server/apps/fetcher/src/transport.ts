// 판정을 통과한 주소로만 접속한다(고정). 이름은 Host·SNI·인증서 확인에만 쓰고 다시 풀지 않는다.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

export type Transport = (url: URL, address: string, headers: Record<string, string>, signal: AbortSignal) => Promise<IncomingMessage>;

const pinned = (address: string): LookupFunction => (_hostname, options, callback) => {
  const family = isIP(address);
  if (options.all) callback(null, [{ address, family }]);
  else callback(null, address, family);
};

export const nodeTransport: Transport = (url, address, headers, signal) =>
  new Promise((resolve, reject) => {
    const send = url.protocol === 'http:' ? httpRequest : httpsRequest;
    // agent: false — 앞 접속을 다시 쓰면 고정을 건너뛴다.
    const req = send(url, { method: 'GET', headers, signal, agent: false, lookup: pinned(address) }, resolve);
    req.on('error', reject);
    req.end();
  });
