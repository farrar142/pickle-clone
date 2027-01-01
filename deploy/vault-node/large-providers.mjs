// 가짜 메일·드라이브 제공사(시험 전용). 받은 본문의 크기만 적는다. 값은 모두 가짜다.
import { readFileSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import { createServer as tls } from 'node:tls';

const key = readFileSync('/certs/server.key');
const cert = readFileSync('/certs/server.crt');
const received = [];
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

https({ key, cert }, (req, res) => {
  let bytes = 0;
  req.on('data', (chunk) => (bytes += chunk.length));
  req.on('end', () => {
    const path = req.url.split('?')[0];
    const json = (status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(value && JSON.stringify(value));
    if (path === '/token') {
      const id_token = `${part({ alg: 'RS256' })}.${part({ sub: 'fake-sub', email: 'a@example.com' })}.${part('sig')}`;
      return json(200, { access_token: 'fake-access', refresh_token: 'fake-refresh', token_type: 'Bearer', expires_in: 3600, scope: 'openid email', id_token });
    }
    received.push({ path, bytes });
    if (path.endsWith('/sendMail')) return json(202);
    json(200, { id: 'fake-id', name: 'fake', mimeType: 'application/octet-stream' });
  });
}).listen(443);

// SMTP: 로그인과 보내기만 안다.
tls({ key, cert }, (socket) => {
  let text = '';
  let data = null;
  let bytes = 0;
  let login = 0;
  const say = (line) => socket.write(`${line}\r\n`);
  socket.on('error', () => {});
  say('220 fake');
  socket.on('data', (chunk) => {
    text += chunk.toString('latin1');
    if (data !== null) {
      // 끝 표시가 조각에 걸칠 수 있어 꼬리만 남기고 센다.
      const end = text.indexOf('\r\n.\r\n');
      if (end < 0) {
        bytes += text.length - 4;
        text = text.slice(-4);
        return;
      }
      received.push({ path: 'smtp', bytes: bytes + end });
      text = text.slice(end + 5);
      data = null;
      say('250 ok');
    }
    for (let at = text.indexOf('\r\n'); at >= 0 && data === null; at = text.indexOf('\r\n')) {
      const line = text.slice(0, at);
      text = text.slice(at + 2);
      if (/^(EHLO|HELO)/i.test(line)) say('250 fake');
      else if (/^AUTH LOGIN/i.test(line)) {
        login = 2;
        say('334 VXNlcm5hbWU6');
      } else if (login === 2) {
        login = 1;
        say('334 UGFzc3dvcmQ6');
      } else if (login === 1) {
        login = 0;
        say('235 ok');
      } else if (/^DATA/i.test(line)) {
        data = true;
        bytes = 0;
        say('354 go');
      } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
      else say('250 ok');
    }
  });
}).listen(465);

http((req, res) => res.end(JSON.stringify(received))).listen(8081);
