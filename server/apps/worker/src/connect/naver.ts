// 네이버 메일의 IMAP(`imap.ts`)·SMTP(`smtp.ts`)를 `MailSource`·`MailSink` 로 감싼다(명세 06 §12, 21 §7). 읽기와 보내기만 한다. id 는 `{box}:{uidValidity}:{uid}`.
// `threadKey` 는 `Message-ID` 이고, `thread` 는 그 메일과 그것에 답한 것(`In-Reply-To`·`References`)을 찾는다.
import type { MailAddress, MailBox, MailMessage as ImapMessage, NaverMail } from '@pickle/core/connect/imap.js';
import type { NodeNaver } from '@pickle/core/connect/imapNode.js';
import { SmtpError, smtpSend } from '@pickle/core/connect/smtp.js';
import type { ConnectSettings } from '@pickle/protocol';
import { sentNothing } from '@pickle/vault';
import { messageIdFor, rfc822 } from './mime.js';
import { MailNotSent, type MailMessage, type MailQuery, type MailSink, type MailSource, type MailSummary } from './mail.js';

const SNIPPET = 200;
const DAY = 24 * 3_600_000;
/** 첨부가 있는 것만 찾을 때 훑는 새 메일의 수. */
const ATTACHMENT_LOOK = 200;
export const NAVER_SEND_FAILED_TEXT = '보내지 못했어요. 네이버 메일 환경설정의 POP3/IMAP 설정에서 IMAP/SMTP 사용을 켰는지 확인해 주세요.';
export const NAVER_ONLY_TEXT = '네이버 메일은 읽고 보내기만 돼요.';

const shown = (a: MailAddress) => (a.name ? `"${a.name.replace(/["\\]/g, '')}" <${a.address}>` : a.address);

const summaryOf = (m: MailMessage): MailSummary => ({ id: m.id, from: m.from, subject: m.subject, snippet: m.snippet, date: m.date, fromMe: m.fromMe, threadKey: m.threadKey, replyTo: m.replyTo, listed: m.listed });

export function naverSource(mail: NaverMail): MailSource {
  const read = new Map<string, MailMessage>();
  const raw = new Map<string, ImapMessage>();

  const keep = (box: MailBox, uidValidity: number, m: ImapMessage): MailMessage => {
    const id = `${box}:${uidValidity}:${m.uid}`;
    const found: MailMessage = {
      id,
      from: m.from ? (m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address) : '',
      subject: m.subject,
      snippet: m.text.replace(/\s+/g, ' ').slice(0, SNIPPET),
      date: m.date,
      fromMe: box === 'sent',
      threadKey: m.messageId,
      replyTo: m.replyTo,
      listed: m.listed,
      body: m.text,
    };
    read.set(id, found);
    raw.set(id, m);
    return found;
  };

  /** 한 메일함에서 조건에 맞는 것(새것부터). IMAP 검색은 날짜까지만 보므로 시각은 받은 뒤에 거른다. */
  async function search(box: MailBox, q: MailQuery): Promise<MailMessage[]> {
    const { uidValidity, uids: listed } = await mail.list(box, {
      text: q.text,
      from: q.from,
      subject: q.subject,
      since: q.since,
      before: q.until ? new Date(q.until.getTime() + DAY) : undefined,
      limit: q.attachment ? ATTACHMENT_LOOK : q.limit,
    });
    const uids = q.attachment ? (await mail.withFiles(box, listed)).slice(0, q.limit) : listed;
    return (await mail.fetch(box, uids))
      .filter((m) => (!q.since || m.date >= q.since) && (!q.until || m.date < q.until))
      .map((m) => keep(box, uidValidity, m));
  }

  /** 머리말만 훑어 그 대화의 것을 고른다(서버의 머리말 검색에 기대지 않는다). */
  async function inThread(box: MailBox, thread: string, q: MailQuery): Promise<string[]> {
    const { uidValidity, uids } = await mail.list(box, { since: q.since });
    return (await mail.headers(box, uids)).filter((m) => m.messageId === thread || m.replyTo.includes(thread)).map((m) => `${box}:${uidValidity}:${m.uid}`);
  }

  const message = async (id: string): Promise<MailMessage | null> => {
    const known = read.get(id);
    if (known) return known;
    const [box, validity, uid] = id.split(':');
    if (box !== 'inbox' && box !== 'sent') return null;
    const now = await mail.list(box, { afterUid: Number(uid) - 1, limit: 1 });
    if (now.uidValidity !== Number(validity)) return null;
    const [found] = await mail.fetch(box, [Number(uid)]);
    return found ? keep(box, now.uidValidity, found) : null;
  };

  return {
    async list(q) {
      // 휴지통은 읽지 않는다.
      if (q.box === 'trash') return [];
      const boxes = q.box === 'all' ? (['inbox', 'sent'] as const) : [q.box];
      const found: MailMessage[] = [];
      if (q.thread) {
        const ids: string[] = [];
        for (const box of boxes) ids.push(...(await inThread(box, q.thread, q)));
        return ids.slice(0, q.limit);
      }
      for (const box of boxes) found.push(...(await search(box, q)));
      return found.sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, q.limit).map((m) => m.id);
    },
    async summaries(ids) {
      const out: MailSummary[] = [];
      for (const id of ids) {
        const m = await message(id);
        if (m) out.push(summaryOf(m));
      }
      return out;
    },
    message,
    async headers(id) {
      if (!(await message(id))) return null;
      const m = raw.get(id)!;
      return {
        from: m.from ? shown(m.from) : '',
        replyTo: m.answerTo.map(shown).join(', '),
        to: m.to.map(shown).join(', '),
        cc: m.cc.map(shown).join(', '),
        subject: m.subject,
        messageId: m.messageId,
        references: m.references.join(' '),
        threadKey: m.messageId,
      };
    },
    async attachments(id) {
      if (!(await message(id))) return [];
      const [box, , uid] = id.split(':');
      const got = await mail.files(box as MailBox, Number(uid));
      // 통째로 받기에 너무 큰 원문은 크기만 알려 「너무 커서」로 끝나게 한다.
      if (!Array.isArray(got)) return [{ name: '첨부', mime: 'application/octet-stream', size: got.tooBig, load: () => Promise.reject(new Error('too big')) }];
      return got.map((f) => ({ name: f.name, mime: f.mime, size: f.data.byteLength, load: () => Promise.resolve(f.data) }));
    },
    async changes(cursor, limit) {
      const [validity, last] = (cursor ?? '').split(':').map(Number);
      const newest = await mail.list('inbox', { limit: 1 });
      const at = (uid: number) => `${newest.uidValidity}:${uid}`;
      if (cursor === null) return { ids: [], cursor: at(newest.uids[0] ?? 0) };
      const stale = validity !== newest.uidValidity;
      const got = await mail.list('inbox', stale ? { since: new Date(Date.now() - 2 * DAY), limit } : { afterUid: last, limit });
      return {
        ids: got.uids.map((uid) => `inbox:${got.uidValidity}:${uid}`),
        cursor: at(Math.max(newest.uids[0] ?? 0, stale ? 0 : last!)),
      };
    },
    close: () => mail.close(),
  };
}

export interface NaverAccount {
  email: string;
  /** 보낸다. 받지 않은 것이 확실하면 `MailNotSent` 를 던진다. */
  submit(recipients: string[], data: Buffer): Promise<void>;
}

/** 애플리케이션 비밀번호를 worker 가 여는 서버의 보내기. */
export const smtpSubmit = (smtp: ConnectSettings['naverSmtp'], email: string, password: string): NaverAccount['submit'] => async (recipients, data) => {
  try {
    await smtpSend(smtp, email, password, { from: email, recipients, data });
  } catch (e) {
    if (e instanceof SmtpError && e.code !== 'unknown') throw new MailNotSent(e.message, NAVER_SEND_FAILED_TEXT);
    throw e;
  }
};

/** 비밀번호를 노드가 드는 서버의 보내기. */
export const nodeSubmit = (node: Pick<NodeNaver, 'submit'>): NaverAccount['submit'] => async (recipients, data) => {
  let accepted: boolean;
  try {
    accepted = await node.submit(recipients, data);
  } catch (e) {
    if (sentNothing(e)) throw new MailNotSent('not sent');
    throw e;
  }
  if (!accepted) throw new MailNotSent('rejected', NAVER_SEND_FAILED_TEXT);
};

/** 보내기만 한다. 네이버 편지함은 바꾸지 않는다. */
export function naverSink(account: NaverAccount): MailSink {
  const readOnly = () => Promise.reject(new Error('naver mailbox is read only'));
  return {
    async send(m) {
      const from = m.from || account.email;
      const messageId = messageIdFor(from);
      await account.submit([...m.to, ...m.cc, ...m.bcc], rfc822({ ...m, from }, { bcc: false, messageId }));
      return m.threadKey ?? messageId;
    },
    saveDraft: readOnly,
    change: readOnly,
  };
}
