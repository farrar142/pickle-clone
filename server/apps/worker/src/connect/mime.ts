// 보낼 메일의 RFC 822 글. Gmail 올리기와 SMTP 가 함께 쓴다.
import { randomUUID } from 'node:crypto';
import type { OutgoingMail } from './mail.js';

/** 머리글 값에 줄바꿈이 섞이면 다른 머리글이 끼어든다. */
const flat = (v: string): string => v.replace(/[\r\n\0]+/g, ' ').trim();

const base64Lines = (data: Uint8Array): string => Buffer.from(data).toString('base64').replace(/.{76}/g, '$&\r\n');

/** 아스키가 아닌 머리글은 RFC 2047 낱말로 나눠 싣는다. */
function words(value: string): string {
  const text = flat(value);
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const out: string[] = [];
  let chunk = '';
  for (const c of text) {
    if (Buffer.byteLength(chunk + c) > 45) {
      out.push(chunk);
      chunk = '';
    }
    chunk += c;
  }
  out.push(chunk);
  return out.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join('\r\n ');
}

const fileName = (name: string): string => `UTF-8''${encodeURIComponent(flat(name)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/** [bcc] 는 받는 곳이 따로 적는 길(SMTP)에서는 머리말에 싣지 않는다. */
export const messageIdFor = (from: string): string => `<${randomUUID()}@${flat(from).split('@')[1] ?? 'localhost'}>`;

export function rfc822(mail: OutgoingMail, { bcc = true, messageId = messageIdFor(mail.from) }: { bcc?: boolean; messageId?: string } = {}): Buffer {
  const addresses = (list: string[]) => list.map(flat).join(', ');
  const head = [
    `From: ${flat(mail.from)}`,
    ...(mail.to.length ? [`To: ${addresses(mail.to)}`] : []),
    ...(mail.cc.length ? [`Cc: ${addresses(mail.cc)}`] : []),
    ...(bcc && mail.bcc.length ? [`Bcc: ${addresses(mail.bcc)}`] : []),
    `Subject: ${words(mail.subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${messageId}`,
    ...(mail.inReplyTo ? [`In-Reply-To: ${flat(mail.inReplyTo)}`] : []),
    ...(mail.references ? [`References: ${flat(mail.references)}`] : []),
    'MIME-Version: 1.0',
  ];
  const text = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', base64Lines(Buffer.from(mail.body))];
  if (mail.attachments.length === 0) return Buffer.from([...head, ...text, ''].join('\r\n'));
  const boundary = `mix_${randomUUID()}`;
  const parts = mail.attachments.flatMap((a) => [
    `--${boundary}`,
    `Content-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(a.mime) ? a.mime : 'application/octet-stream'}`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename*=${fileName(a.name)}`,
    '',
    base64Lines(a.data),
  ]);
  return Buffer.from([...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`, ...text, ...parts, `--${boundary}--`, ''].join('\r\n'));
}
