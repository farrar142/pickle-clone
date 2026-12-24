import { createServer, type Socket } from 'node:net';

export interface FakeSmtp {
  port: number;
  /** 접수한 메일의 원문. */
  messages: string[];
  /** 단계별로 돌려줄 거절 줄. 비우면 받는다. */
  reject: { auth?: string; from?: string; rcpt?: string; data?: string };
  /** `silent` 는 인사 없이 붙들고, `drop` 은 EHLO 에서 끊는다. */
  mode: 'ok' | 'silent' | 'drop';
  close(): Promise<void>;
}

/** 프로세스 안의 가짜 SMTP. STARTTLS 는 내지 않는다. */
export async function startFakeSmtp(): Promise<FakeSmtp> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    if (fake.mode === 'silent') return;
    const say = (line: string) => socket.write(`${line}\r\n`);
    let buffer = '';
    let data: string[] | null = null;
    say('220 fake ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line !== '.') data.push(line);
          else {
            if (fake.reject.data) say(fake.reject.data);
            else {
              fake.messages.push(data.join('\n'));
              say('250 2.0.0 queued');
            }
            data = null;
          }
          continue;
        }
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO') {
          if (fake.mode === 'drop') socket.destroy();
          else socket.write('250-fake\r\n250 AUTH PLAIN\r\n');
        } else if (verb === 'STAR') say('502 5.5.1 not supported');
        else if (verb === 'AUTH') say(fake.reject.auth ?? '235 2.7.0 ok');
        else if (verb === 'MAIL') say(fake.reject.from ?? '250 2.1.0 ok');
        else if (verb === 'RCPT') say(fake.reject.rcpt ?? '250 2.1.5 ok');
        else if (verb === 'DATA') {
          data = [];
          say('354 go');
        } else if (verb === 'QUIT') socket.end('221 bye\r\n');
        else say('250 ok');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const fake: FakeSmtp = {
    port: (server.address() as { port: number }).port,
    messages: [],
    reject: {},
    mode: 'ok',
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
  return fake;
}
