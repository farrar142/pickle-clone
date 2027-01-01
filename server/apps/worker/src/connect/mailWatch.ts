// 새 메일 확인 어댑터 `MailWatch`(명세 11 §7·§16): 지메일 history 와 IMAP UID. 위치 뒤의 것을 한 번에 정한 수까지 읽고,
// 남으면 위치를 남은 것 앞에 둔다. 조회만 한다.
import type { AuthedFetch } from '@pickle/core/connect/authed.js';
import { bodyOf, get, GoogleApiError, header, unescape, withQuery, type GmailMessage } from './gmail.js';
import type { NaverMail } from '@pickle/core/connect/imap.js';

export interface WatchedMail {
  /** 연결 안에서 메일 하나를 가르는 값. */
  id: string;
  /** 보낸이 머리말 그대로(`이름 <주소>`). */
  from: string;
  subject: string;
  snippet: string;
  date: Date;
  /** 사용자가 보낸 것이거나 받은편지함 밖이다. */
  skip: boolean;
  /** 지메일의 프로모션·소셜 분류. */
  bulk: boolean;
  /** IMAP 의 `List-Unsubscribe` 메일. 자동화의 거르기는 보지 않고 먼저 말하기만 광고로 친다(명세 22 §4). */
  listed?: boolean;
  /** 같은 대화를 가르는 값. */
  thread: string;
  body(): Promise<string>;
}

/** 지메일은 `h`(historyId)와 아직 못 읽은 id, IMAP 은 `v`(UIDVALIDITY)와 마지막 UID. */
export interface MailPosition {
  h?: string;
  pending?: string[];
  v?: number;
  uid?: number;
  /** Outlook 은 마지막으로 읽은 메일의 받은 시각과, 그 시각의 id. */
  t?: string;
  ids?: string[];
}

export interface MailRead {
  mails: WatchedMail[];
  position: MailPosition;
  /** 위치를 못 쓰게 돼 [since] 뒤만 다시 찾았다. 그 앞의 것은 보지 못한다. */
  lost?: true;
}

export interface MailWatch {
  /** [position] 이 null 이면 지금 위치만 돌려준다. [since] 는 지메일 위치를 못 쓰게 됐을 때 다시 찾는 시각이다. */
  read(position: MailPosition | null, o: { since: Date; max: number }): Promise<MailRead>;
  close(): Promise<void>;
}

const SNIPPET = 200;
const PARALLEL = 5;
const SEARCH_MAX = 500;

interface History {
  history?: Array<{ id: string; messagesAdded?: Array<{ message: { id: string } }> }>;
  historyId: string;
  nextPageToken?: string;
}

export function gmailWatch(baseUrl: string, call: AuthedFetch): MailWatch {
  const api = `${baseUrl.replace(/\/+$/, '')}/gmail/v1/users/me`;
  const missing = (e: unknown) => e instanceof GoogleApiError && e.status === 404;
  const now = async (): Promise<string> => (await get<{ historyId: string }>(new URL(`${api}/profile`), call)).historyId;

  const one = async (id: string): Promise<WatchedMail | null> => {
    const url = `${api}/messages/${encodeURIComponent(id)}`;
    let m: GmailMessage;
    try {
      m = await get<GmailMessage>(withQuery(url, [['format', 'metadata'], ['metadataHeaders', 'From'], ['metadataHeaders', 'Subject']]), call);
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
    const labels = m.labelIds ?? [];
    return {
      id: m.id,
      from: header(m, 'From'),
      subject: header(m, 'Subject'),
      snippet: unescape(m.snippet ?? '').slice(0, SNIPPET),
      date: new Date(Number(m.internalDate ?? 0)),
      skip: !labels.includes('INBOX') || labels.includes('SENT') || labels.includes('DRAFT'),
      bulk: labels.includes('CATEGORY_PROMOTIONS') || labels.includes('CATEGORY_SOCIAL'),
      thread: m.threadId,
      body: async () => bodyOf((await get<GmailMessage>(withQuery(url, [['format', 'full']]), call)).payload),
    };
  };
  const read = async (ids: string[]): Promise<WatchedMail[]> => {
    const out: WatchedMail[] = [];
    for (let n = 0; n < ids.length; n += PARALLEL) out.push(...(await Promise.all(ids.slice(n, n + PARALLEL).map(one))).flatMap((m) => m ?? []));
    return out;
  };

  /** [h] 뒤에 받은편지함에 온 것. 넘치면 위치는 읽은 마지막 기록이다. */
  const history = async (h: string, max: number): Promise<{ ids: string[]; h: string }> => {
    const ids = new Set<string>();
    let page: string | undefined;
    let last = h;
    for (;;) {
      const got = await get<History>(withQuery(`${api}/history`, [['startHistoryId', h], ['historyTypes', 'messageAdded'], ['labelId', 'INBOX'], ...(page ? [['pageToken', page] as [string, string]] : [])]), call);
      for (const record of got.history ?? []) {
        const added = (record.messagesAdded ?? []).map((a) => a.message.id).filter((id) => !ids.has(id));
        if (ids.size > 0 && ids.size + added.length > max) return { ids: [...ids], h: last };
        for (const id of added) ids.add(id);
        last = record.id;
      }
      page = got.nextPageToken;
      if (!page) return { ids: [...ids], h: got.historyId };
    }
  };

  return {
    async read(position, { since, max }) {
      if (!position?.h) return { mails: [], position: { h: await now() } };
      const rest = (h: string, ids: string[]): MailPosition => ({ h, ...(ids.length > max ? { pending: ids.slice(max) } : {}) });
      if (position.pending?.length) return { mails: await read(position.pending.slice(0, max)), position: rest(position.h, position.pending) };
      try {
        const got = await history(position.h, max);
        return { mails: await read(got.ids), position: { h: got.h } };
      } catch (e) {
        if (!missing(e)) throw e;
      }
      const h = await now();
      const q = `in:inbox after:${Math.floor(since.getTime() / 1000)}`;
      const found = await get<{ messages?: Array<{ id: string }> }>(withQuery(`${api}/messages`, [['q', q], ['maxResults', String(SEARCH_MAX)]]), call);
      // 새것부터 오므로 오래된 것부터 읽는다.
      const ids = (found.messages ?? []).map((m) => m.id).reverse();
      return { mails: await read(ids.slice(0, max)), position: rest(h, ids), lost: true };
    },
    close: async () => {},
  };
}

export function imapWatch(mail: NaverMail, accountEmail: string): MailWatch {
  const me = accountEmail.toLowerCase();
  return {
    async read(position, { max }) {
      const newest = await mail.list('inbox', { limit: 1 });
      // 편지함이 다시 매겨졌으면 기준만 새로 잡는다.
      if (position?.uid === undefined || position.v !== newest.uidValidity) return { mails: [], position: { v: newest.uidValidity, uid: newest.uids[0] ?? 0 } };
      const found = await mail.list('inbox', { afterUid: position.uid, limit: Number.MAX_SAFE_INTEGER });
      const uids = found.uids.reverse().slice(0, max);
      const mails = (await mail.fetch('inbox', uids)).map((m): WatchedMail => ({
        id: `${found.uidValidity}:${m.uid}`,
        from: m.from ? (m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address) : '',
        subject: m.subject,
        snippet: m.text.replace(/\s+/g, ' ').slice(0, SNIPPET),
        date: m.date,
        skip: m.from?.address.toLowerCase() === me,
        bulk: false,
        listed: m.listed,
        thread: m.threadRoot || `${found.uidValidity}:${m.uid}`,
        body: async () => m.text,
      }));
      return { mails, position: { v: found.uidValidity, uid: uids.at(-1) ?? position.uid } };
    },
    close: () => mail.close(),
  };
}
