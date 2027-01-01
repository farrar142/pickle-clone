// 네이버 IMAP(`imap.ts`)을 `MailSource` 로 감싼다(명세 06 §12). id 는 `{box}:{uidValidity}:{uid}`.
// `threadKey` 는 `Message-ID` 이고, `thread` 는 그 메일과 그것에 답한 것(`In-Reply-To`·`References`)을 찾는다.
import type { MailBox, MailMessage as ImapMessage, NaverMail } from '@pickle/core/connect/imap.js';
import type { MailMessage, MailQuery, MailSource, MailSummary } from './mail.js';

const SNIPPET = 200;
const DAY = 24 * 3_600_000;

const summaryOf = (m: MailMessage): MailSummary => ({ id: m.id, from: m.from, subject: m.subject, snippet: m.snippet, date: m.date, fromMe: m.fromMe, threadKey: m.threadKey, replyTo: m.replyTo });

export function naverSource(mail: NaverMail): MailSource {
  const read = new Map<string, MailMessage>();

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
      body: m.text,
    };
    read.set(id, found);
    return found;
  };

  /** 한 메일함에서 조건에 맞는 것(새것부터). IMAP 검색은 날짜까지만 보므로 시각은 받은 뒤에 거른다. */
  async function search(box: MailBox, q: MailQuery): Promise<MailMessage[]> {
    const { uidValidity, uids } = await mail.list(box, {
      text: q.text,
      since: q.since,
      before: q.until ? new Date(q.until.getTime() + DAY) : undefined,
      limit: q.limit,
    });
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
