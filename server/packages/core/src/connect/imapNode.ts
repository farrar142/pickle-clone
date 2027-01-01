// 금고가 켜진 서버의 네이버 메일은 노드가 비밀번호를 들고 로그인해 읽고 보낸다(명세 03 §11).
// 노드의 찾기는 보낸이·제목·날짜만 본다. 편지함을 바꾸는 호출은 없다.
import PostalMime from 'postal-mime';
import { sentNothing, VaultError, type MailAnswer, type MailReadRequest, type SecretVault, type VaultRecord } from '@pickle/vault';
import { ConnectionClosed } from './closed.js';
import type { MailBox, MailFile, MailListQuery, MailMessage, NaverMail } from './imap.js';

const PAGE = 50;
/** 목록 하나가 넘기는 쪽 수. 쪽마다 접근 기록이 남는다. */
const MAX_PAGES = 10;
const SENT = /^(Sent Messages|Sent)$/i;

export interface NodeNaver extends NaverMail {
  /** 받는 사람이 거절하면 `false`. `message` 는 줄 끝이 CRLF 인 ASCII. */
  submit(recipients: string[], message: Uint8Array): Promise<boolean>;
}

export interface NodeNaverOptions {
  vault: SecretVault;
  userId: string;
  record: VaultRecord;
  context: string;
  parse(uid: number, date: Date, raw: Buffer): Promise<MailMessage>;
  filesOf(raw: Buffer): Promise<MailFile[]>;
  /** 비밀번호를 더 쓸 수 없을 때 「다시 연결 필요」로 바꾼다. */
  reconnect(): Promise<void>;
}

interface Listed {
  uid: number;
  headers: string;
  size: number;
}
interface Page {
  uid_validity: number;
  messages: Listed[];
  next_uid: number | null;
}

const ymd = (date: Date): string => date.toISOString().slice(0, 10);

export function nodeNaverMail(o: NodeNaverOptions): NodeNaver {
  const node = o.vault.connected!;
  const call = { userId: o.userId, record: o.record, context: o.context };
  const heads = new Map<string, MailMessage>();
  const validity = new Map<MailBox, number>();
  /** 찾기가 준 크기와, 첨부가 있는 꼴(`multipart/mixed`)인가. */
  const listed = new Map<string, { size: number; mixed: boolean }>();
  let sentName: string | null | undefined;

  /** `asIs` 가 고르는 거절은 연결 상태로 바꾸지 않고 그대로 던진다. */
  const answered = async (run: () => Promise<MailAnswer>, asIs: (e: VaultError) => boolean = (e) => e.code === 'too_large'): Promise<MailAnswer> => {
    let answer: MailAnswer;
    try {
      answer = await run();
    } catch (e) {
      if (!(e instanceof VaultError)) throw e;
      if (e.code === 'delegation_absent') throw new ConnectionClosed('locked');
      if (asIs(e)) throw e;
      if (e.code === 'record_invalid' || e.code === 'key_mismatch') {
        await o.reconnect();
        throw new ConnectionClosed('reconnect');
      }
      throw new ConnectionClosed('error');
    }
    if (answer.result === 'login_refused') {
      await o.reconnect();
      throw new ConnectionClosed('reconnect');
    }
    return answer;
  };
  const read = async (request: MailReadRequest): Promise<MailAnswer> => answered(() => node.mailRead({ ...call, request }));

  const folder = async (box: MailBox): Promise<string | null> => {
    if (box === 'inbox') return 'INBOX';
    if (sentName === undefined) {
      const answer = await read({ action: 'folders' });
      if (answer.result !== 'ok') throw new ConnectionClosed('error');
      const { folders } = JSON.parse(answer.data.toString()) as { folders: Array<{ name: string }> };
      sentName = folders.find((f) => SENT.test(f.name))?.name ?? null;
    }
    return sentName;
  };

  /** 조건 하나(보낸이 또는 제목)로 새것부터 쪽을 넘기며 모은다. */
  async function search(box: MailBox, mailbox: string, q: MailListQuery, word: { from?: string; subject?: string }, found: Set<number>): Promise<void> {
    const match = { ...(q.from ? { from: q.from } : {}), ...(q.subject ? { subject: q.subject } : {}), ...word };
    const limit = q.limit ?? PAGE * MAX_PAGES;
    let before: number | undefined;
    let mine = 0;
    const pages = Math.max(MAX_PAGES, Math.ceil(limit / PAGE) * 2);
    for (let page = 0; page < pages && mine < limit; page += 1) {
      const answer = await read({ action: 'search', mailbox, ...match, limit: PAGE, ...(q.since ? { since: ymd(q.since) } : {}), ...(before ? { before_uid: before } : {}) });
      if (answer.result !== 'ok') throw new ConnectionClosed('error');
      const got = JSON.parse(answer.data.toString()) as Page;
      validity.set(box, got.uid_validity);
      for (const m of got.messages) {
        if (m.uid <= (q.afterUid ?? 0)) return;
        const raw = Buffer.from(m.headers, 'base64url');
        const date = new Date((await PostalMime.parse(raw).catch(() => null))?.date ?? 0);
        heads.set(`${box}:${m.uid}`, await o.parse(m.uid, date, raw));
        listed.set(`${box}:${m.uid}`, { size: m.size, mixed: /^content-type:\s*multipart\/mixed/im.test(raw.toString('latin1')) });
        // 노드의 찾기에는 「이 날 앞」이 없어 받은 뒤에 거른다.
        if (q.before && date >= q.before) continue;
        if (mine >= limit) return;
        found.add(m.uid);
        mine += 1;
      }
      if (!got.next_uid) return;
      before = got.next_uid;
    }
  }

  const one = async (box: MailBox, mailbox: string, uid: number): Promise<MailMessage | null> => {
    if (!validity.has(box)) await search(box, mailbox, { limit: 1 }, {}, new Set());
    let answer: MailAnswer;
    try {
      answer = await read({ action: 'read', mailbox, uid, uid_validity: validity.get(box)! });
    } catch (e) {
      // 너무 큰 메일은 읽지 않는다.
      if (e instanceof VaultError) return null;
      throw e;
    }
    if (answer.result !== 'ok') return null;
    const date = heads.get(`${box}:${uid}`)?.date ?? new Date((await PostalMime.parse(answer.data).catch(() => null))?.date ?? 0);
    return o.parse(uid, date, answer.data);
  };

  return {
    async list(box, q = {}) {
      const mailbox = await folder(box);
      if (!mailbox) return { uidValidity: 0, uids: [] };
      const found = new Set<number>();
      if (q.text) {
        await search(box, mailbox, q, { from: q.text }, found);
        await search(box, mailbox, q, { subject: q.text }, found);
      } else await search(box, mailbox, q, {}, found);
      const uids = [...found].sort((a, b) => b - a);
      return { uidValidity: validity.get(box) ?? 0, uids: uids.slice(0, q.limit ?? uids.length) };
    },
    async fetch(box, uids) {
      const mailbox = await folder(box);
      const out: MailMessage[] = [];
      for (const uid of mailbox ? uids : []) {
        const m = await one(box, mailbox!, uid);
        if (m) out.push(m);
      }
      return out;
    },
    async headers(box, uids) {
      const mailbox = await folder(box);
      const out: MailMessage[] = [];
      for (const uid of mailbox ? uids : []) {
        const m = heads.get(`${box}:${uid}`) ?? (await one(box, mailbox!, uid));
        if (m) out.push(m);
      }
      return out;
    },
    async withFiles(box, uids) {
      return uids.filter((uid) => listed.get(`${box}:${uid}`)?.mixed);
    },
    async files(box, uid) {
      const mailbox = await folder(box);
      if (!mailbox) return [];
      if (!validity.has(box)) await search(box, mailbox, { limit: 1 }, {}, new Set());
      let answer: MailAnswer;
      try {
        answer = await read({ action: 'read', mailbox, uid, uid_validity: validity.get(box)! });
      } catch (e) {
        if (e instanceof VaultError && e.code === 'too_large') return { tooBig: listed.get(`${box}:${uid}`)?.size ?? Number.MAX_SAFE_INTEGER };
        throw e;
      }
      return answer.result === 'ok' ? o.filesOf(answer.data) : [];
    },
    async submit(recipients, message) {
      const answer = await answered(() => node.mailSubmit({ ...call, recipients, message }), sentNothing);
      if (answer.result === 'rejected') return false;
      if (answer.result !== 'accepted') throw new ConnectionClosed('error');
      return true;
    },
    close: async () => {},
  };
}
