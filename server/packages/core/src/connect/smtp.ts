// SMTP 로 메일 한 통을 보낸다(명세 21 §7). 465 는 처음부터 TLS 다. 메일 글·주소·비밀번호는 로그에 남기지 않는다.
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { ConnectSettings } from '@pickle/protocol';

const REPLY_TIMEOUT_MS = 60_000;

/**
 * `unknown` 만 보냈을 수 있다(본문을 다 보낸 뒤 답이 없다). 나머지는 보내지 않은 것이 확실하다.
 * `auth` 는 로그인 거절(SMTP 사용이 꺼져 있을 때도), `rejected` 는 서버가 받지 않음, `unreachable` 은 닿지 않음.
 */
export class SmtpError extends Error {
  constructor(readonly code: 'auth' | 'rejected' | 'unreachable' | 'unknown') {
    super(`smtp ${code}`);
    this.name = 'SmtpError';
  }
}

interface Reply {
  code: number;
  lines: string[];
}

/** 답을 한 덩이씩 읽는다. 끊기면 null. */
function replies(socket: Socket): () => Promise<Reply | null> {
  let buffer = '';
  let lines: string[] = [];
  const done: Reply[] = [];
  let failed = false;
  let wake: (() => void) | null = null;
  const fail = () => {
    failed = true;
    socket.destroy();
    wake?.();
  };
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      lines.push(line.slice(4));
      if (line[3] === '-') continue;
      done.push({ code: Number(line.slice(0, 3)), lines });
      lines = [];
      wake?.();
    }
    if (buffer.length > 64 * 1024) fail();
  });
  socket.on('error', fail);
  socket.on('close', fail);
  socket.setTimeout(REPLY_TIMEOUT_MS, fail);
  return async () => {
    for (;;) {
      const reply = done.shift();
      if (reply) return reply;
      if (failed) return null;
      await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
    }
  };
}

export interface SmtpMail {
  from: string;
  /** 받는 사람·참조·숨은 참조 모두. */
  recipients: string[];
  /** RFC 822 글(숨은 참조 머리말 없이). */
  data: Buffer;
}

export async function smtpSend(settings: ConnectSettings['naverSmtp'], user: string, password: string, mail: SmtpMail): Promise<void> {
  // 줄바꿈이 섞인 주소는 명령을 끼워 넣는다.
  if ([mail.from, ...mail.recipients].some((a) => /[\p{Cc}<>]/u.test(a)) || mail.recipients.length === 0) throw new SmtpError('rejected');
  const socket = settings.plain ? netConnect({ host: settings.host, port: settings.port }) : tlsConnect({ host: settings.host, port: settings.port, servername: settings.host });
  const next = replies(socket);
  /** [line] 을 보내고 답이 [ok] 가 아니면 던진다. */
  const say = async (line: string | null, ok: number, refused: 'auth' | 'rejected' = 'rejected') => {
    if (line !== null) socket.write(`${line}\r\n`);
    const reply = await next();
    if (!reply) throw new SmtpError('unreachable');
    if (reply.code !== ok && !(ok === 250 && reply.code === 251)) throw new SmtpError(reply.code >= 400 ? refused : 'unreachable');
  };
  try {
    await say(null, 220);
    await say('EHLO pickle', 250);
    await say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${password}`).toString('base64')}`, 235, 'auth');
    await say(`MAIL FROM:<${mail.from}>`, 250);
    for (const to of mail.recipients) await say(`RCPT TO:<${to}>`, 250);
    await say('DATA', 354);
    // 점으로 시작하는 줄에는 점을 하나 더 붙인다(RFC 5321 §4.5.2).
    const body = mail.data.toString('utf8').replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..').replace(/(\r\n)?$/, '\r\n');
    socket.write(`${body}.\r\n`);
    const reply = await next();
    if (!reply) throw new SmtpError('unknown');
    if (reply.code !== 250) throw new SmtpError(reply.code >= 400 ? 'rejected' : 'unknown');
    socket.write('QUIT\r\n');
  } finally {
    socket.end();
  }
}
