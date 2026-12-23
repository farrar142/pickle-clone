/* eslint-disable @typescript-eslint/no-require-imports -- 컨테이너에서 `node -e` 로 도는 CommonJS */
// 작업 컴퓨터 안에서 브라우저의 모든 통신이 지나는 HTTP proxy. 컨테이너 안에서 `node -e` 로 돈다(의존 없음).
// 이름은 여기서 풀고, 확인한 주소로만 잇는다. 컨테이너 자신과 바로 붙은 망에는 잇지 않는다.
'use strict';
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const dns = require('node:dns');

/** `map` 은 시험의 가짜 웹만 쓴다(명령줄로만 받는다). */
const { port = 3129, map = {} } = JSON.parse(process.argv[1] || '{}');

const fixed = [
  ['0.0.0.0', 8, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['::', 128, 'ipv6'],
  ['::1', 128, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
];

/** 컨테이너의 망 주소는 떠 있는 동안 늘 수 있어 연결마다 다시 본다. */
function closed() {
  const list = new net.BlockList();
  for (const [address, prefix, family] of fixed) list.addSubnet(address, prefix, family);
  for (const i of Object.values(os.networkInterfaces()).flat()) {
    const [address, prefix] = (i.cidr || `${i.address}/${i.family === 'IPv4' ? 32 : 128}`).split('/');
    const family = i.family === 'IPv4' ? 'ipv4' : 'ipv6';
    list.addAddress(address, family);
    if (!i.internal) list.addSubnet(address, Number(prefix), family);
  }
  return list;
}

/** 이어도 되는 곳이면 `net.connect` 옵션, 아니면 null. 하나라도 안 되는 주소가 섞이면 잇지 않는다. */
async function destination(host, targetPort) {
  const mapped = map[`${host}:${targetPort}`];
  if (mapped) {
    const [h, p] = mapped.split(':');
    return { host: h, port: Number(p) };
  }
  const name = host.replace(/^\[|\]$/g, '');
  const family = net.isIP(name);
  const found = family ? [{ address: name, family }] : await dns.promises.lookup(name, { all: true });
  const list = closed();
  if (found.some((a) => list.check(a.address, a.family === 4 ? 'ipv4' : 'ipv6'))) return null;
  const lookup = (_name, o, done) => (o.all ? done(null, found) : done(null, found[0].address, found[0].family));
  return { host: name, port: targetPort, lookup };
}

const refuse = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);

const server = http.createServer(async (req, res) => {
  const fail = (status) => {
    if (!res.headersSent) res.writeHead(status, { 'content-length': 0, connection: 'close' });
    res.end();
  };
  try {
    const url = new URL(req.url);
    if (url.protocol !== 'http:') return fail(400);
    const to = await destination(url.hostname, Number(url.port || 80));
    if (!to) return fail(403);
    const headers = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (!/^proxy-/i.test(req.rawHeaders[i])) headers.push(req.rawHeaders[i], req.rawHeaders[i + 1]);
    }
    const out = http.request({ ...to, method: req.method, path: url.pathname + url.search, headers, agent: false }, (r) => {
      res.writeHead(r.statusCode, r.statusMessage, r.rawHeaders);
      r.pipe(res);
      r.on('error', () => res.destroy());
    });
    out.on('error', () => fail(502));
    res.on('close', () => out.destroy());
    req.pipe(out);
  } catch {
    fail(502);
  }
});

// https·ws·wss 는 터널로 온다.
server.on('connect', async (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  try {
    const url = new URL(`http://${req.url}`);
    const to = await destination(url.hostname, Number(url.port || 80));
    if (!to) return refuse(socket, '403 Forbidden');
    const out = net.connect(to, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      out.write(head);
      socket.pipe(out);
      out.pipe(socket);
    });
    out.on('error', () => (out.connecting ? refuse(socket, '502 Bad Gateway') : socket.destroy()));
    out.on('close', () => socket.end());
    socket.on('close', () => out.destroy());
  } catch {
    refuse(socket, '502 Bad Gateway');
  }
});

server.on('upgrade', (_req, socket) => refuse(socket, '400 Bad Request'));
server.requestTimeout = 0;
server.listen(port, '127.0.0.1', () => {
  // 컨테이너에서는 root 로 시작하므로 권한을 내려놓는다(이미지의 브라우저 사용자).
  if (process.platform === 'linux' && process.getuid() === 0) {
    process.setgid(1000);
    process.setuid(1000);
  }
  console.log(`listening ${server.address().port}`);
});
