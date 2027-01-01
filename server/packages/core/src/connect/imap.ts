// 네이버 메일의 IMAP 어댑터(명세 06 §4·§7·§12). 읽기 전용이다: 보내는 명령은 LOGIN·LIST·EXAMINE·UID SEARCH·
// UID FETCH(BODY.PEEK)·LOGOUT 뿐이고 SMTP 는 없다. 메일 글·주소·비밀번호는 로그에 남기지 않는다.
import { nodeNaverMail, type NodeNaver } from './imapNode.js';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { and, eq } from 'drizzle-orm';
import PostalMime, { type Address } from 'postal-mime';
import { connections, vaultKeys } from '@pickle/db';
import { NAVER_SITE, type ConnectSettings, realNaver } from '@pickle/protocol';
import { itemBindBytes, VaultError, verifyVaultSignature, type VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import { ConnectionClosed } from './google.js';
import { markReconnect } from './reconnect.js';

const COMMAND_TIMEOUT_MS = 30_000;
const MAX_LITERAL = 2 * 1024 * 1024;
const MAX_BUFFER = 8 * 1024 * 1024;
/** 메일 하나에서 가져오는 원문의 앞부분. 큰 첨부는 잘린다. */
const MESSAGE_BYTES = 64 * 1024;
const FETCH_BATCH = 10;
const HEADER_BATCH = 100;
const SEARCH_LIMIT = 500;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `auth`: 로그인 거절. `unreachable`: 닿지 않거나 서버가 잠시 못 받는다. `protocol`: 알 수 없는 답. */
export class ImapError extends Error {
  constructor(readonly code: 'auth' | 'unreachable' | 'protocol') {
    super(`imap ${code}`);
    this.name = 'ImapError';
  }
}

export type MailBox = 'inbox' | 'sent';

export interface MailAddress {
  name: string;
  address: string;
}

export interface MailMessage {
  uid: number;
  /** 서버가 받은 때(INTERNALDATE). */
  date: Date;
  from: MailAddress | null;
  to: MailAddress[];
  subject: string;
  /** 본문 글. HTML 만 있으면 태그를 걷은 것. 앞 64KiB 원문에서 뽑는다. */
  text: string;
  /** `Message-ID`(꺾쇠 포함). 없으면 빈 글. */
  messageId: string;
  /** `In-Reply-To`·`References` 의 id. */
  replyTo: string[];
  /** 대화의 첫 메일: `References` 의 첫 id, 없으면 `In-Reply-To`, 없으면 자기 것. */
  threadRoot: string;
}

export type MailHeaders = Pick<MailMessage, 'uid' | 'messageId' | 'replyTo'>;

export interface MailListQuery {
  /** 이 날(포함) 뒤에 받은 것. 날짜까지만 본다. */
  since?: Date;
  /** 이 날(제외) 앞에 받은 것. 날짜까지만 본다. */
  before?: Date;
  /** 이 UID 뒤의 것(따라잡기). */
  afterUid?: number;
  /** 보낸이·제목에 든 낱말. */
  text?: string;
  /** 새것부터 이만큼. 기본 500. */
  limit?: number;
}

export interface NaverMail {
  /** 새것(큰 UID)부터. 보낸 메일함이 없으면 `sent` 는 빈 목록. `uidValidity` 가 바뀌면 저장한 UID 는 못 쓴다. */
  list(box: MailBox, query?: MailListQuery): Promise<{ uidValidity: number; uids: number[] }>;
  /** 준 순서대로. 그 사이 지워진 것은 빠진다. */
  fetch(box: MailBox, uids: number[]): Promise<MailMessage[]>;
  /** 대화를 잇는 머리말만. 본문은 받지 않는다. */
  headers(box: MailBox, uids: number[]): Promise<MailHeaders[]>;
  close(): Promise<void>;
}

/** 답 하나. 리터럴 자리는 `line` 에 `{}` 로 남고 내용은 `literals` 에 차례로 있다. */
interface Reply {
  line: string;
  literals: Buffer[];
}

const quoted = (value: string): string => `"${value.replace(/(["\\])/g, '\\$1')}"`;

/** 한 번에 명령 하나만 보낸다. */
class ImapSocket {
  private buffer: Buffer = Buffer.alloc(0);
  private partial: Reply = { line: '', literals: [] };
  private literal: number | null = null;
  private readonly replies: Reply[] = [];
  private wake: (() => void) | null = null;
  private failed = false;
  private tag = 0;

  private constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => this.feed(chunk));
    socket.on('error', () => this.fail());
    socket.on('close', () => this.fail());
    socket.setTimeout(COMMAND_TIMEOUT_MS, () => this.fail());
  }

  static async open(o: ConnectSettings['naverImap']): Promise<ImapSocket> {
    const imap = new ImapSocket(o.plain ? netConnect({ host: o.host, port: o.port }) : tlsConnect({ host: o.host, port: o.port, servername: o.host }));
    const greeting = await imap.next();
    if (!greeting.line.startsWith('* OK')) {
      imap.destroy();
      throw new ImapError('unreachable');
    }
    return imap;
  }

  destroy(): void {
    this.failed = true;
    this.socket.destroy();
  }

  private fail(): void {
    this.destroy();
    this.wake?.();
  }

  private feed(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.literal !== null) {
        if (this.buffer.length < this.literal) break;
        this.partial.literals.push(this.buffer.subarray(0, this.literal));
        this.buffer = this.buffer.subarray(this.literal);
        this.literal = null;
      }
      const end = this.buffer.indexOf('\r\n');
      if (end < 0) break;
      const line = this.buffer.subarray(0, end).toString('utf8');
      this.buffer = this.buffer.subarray(end + 2);
      const size = /\{(\d+)\}$/.exec(line);
      if (size) {
        this.literal = Number(size[1]);
        if (this.literal > MAX_LITERAL) return this.fail();
        this.partial.line += `${line.slice(0, size.index)}{}`;
        continue;
      }
      this.replies.push({ line: this.partial.line + line, literals: this.partial.literals });
      this.partial = { line: '', literals: [] };
      this.wake?.();
    }
    if (this.buffer.length > MAX_BUFFER) this.fail();
  }

  private async next(): Promise<Reply> {
    for (;;) {
      const reply = this.replies.shift();
      if (reply) return reply;
      if (this.failed) throw new ImapError('unreachable');
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = null;
    }
  }

  /** `literal` 은 명령 끝에 붙는 UTF-8 값이다. 태그 없는 답들을 돌려준다. `NO`·`BAD` 는 던진다. */
  async command(text: string, literal?: Buffer): Promise<Reply[]> {
    const tag = `a${++this.tag}`;
    this.socket.write(`${tag} ${text}${literal ? ` {${literal.length}}` : ''}\r\n`);
    const out: Reply[] = [];
    let pending = literal;
    for (;;) {
      const reply = await this.next();
      if (pending && reply.line.startsWith('+')) {
        this.socket.write(Buffer.concat([pending, Buffer.from('\r\n')]));
        pending = undefined;
        continue;
      }
      if (!reply.line.startsWith(`${tag} `)) {
        out.push(reply);
        continue;
      }
      const status = reply.line.slice(tag.length + 1);
      if (status.startsWith('OK')) return out;
      // 서버 사정(RFC 5530)은 비밀번호가 틀린 것과 가른다.
      if (/^NO \[(UNAVAILABLE|LIMIT|INUSE|SERVERBUG|CONTACTADMIN)\]/i.test(status)) throw new ImapError('unreachable');
      throw new ImapError(text.startsWith('LOGIN ') && status.startsWith('NO') ? 'auth' : 'protocol');
    }
  }
}

const day = (date: Date): string => `${date.getUTCDate()}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()}`;

const addresses = (list: Address[] | undefined): MailAddress[] => (list ?? []).flatMap((a) => (a.group ? addresses(a.group) : a.address ? [{ name: a.name, address: a.address }] : []));

const plain = (html: string): string =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?(<\/\1>|$)/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t\r\n]+/g, ' ')
    .trim();

const messageIds = (value: string | undefined): string[] => value?.match(/<[^<>\s]+>/g) ?? [];

async function parse(uid: number, date: Date, raw: Buffer): Promise<MailMessage> {
  const mail = await PostalMime.parse(raw).catch(() => null);
  return {
    uid,
    date,
    from: addresses(mail?.from ? [mail.from] : [])[0] ?? null,
    to: addresses(mail?.to),
    subject: mail?.subject ?? '',
    text: mail?.text?.trim() || plain(mail?.html ?? ''),
    messageId: messageIds(mail?.messageId)[0] ?? '',
    replyTo: [...new Set([...messageIds(mail?.inReplyTo), ...messageIds(mail?.references)])],
    threadRoot: messageIds(mail?.references)[0] ?? messageIds(mail?.inReplyTo)[0] ?? messageIds(mail?.messageId)[0] ?? '',
  };
}

/** 로그인까지 한 읽기 전용 메일. 실패는 `ImapError`. */
export async function imapLogin(settings: ConnectSettings['naverImap'], user: string, password: string): Promise<NaverMail> {
  // 제어 문자는 명령 줄을 끊는다. 애플리케이션 비밀번호에는 없는 글자다.
  if (/\p{Cc}/u.test(user + password)) throw new ImapError('auth');
  const imap = await ImapSocket.open(settings);
  try {
    await imap.command(`LOGIN ${quoted(user)} ${quoted(password)}`);
  } catch (e) {
    imap.destroy();
    throw e;
  }

  let selected: { box: MailBox; uidValidity: number } | null = null;
  let sentName: string | null | undefined;

  const sentFolder = async (): Promise<string | null> => {
    if (sentName !== undefined) return sentName;
    const folders = (await imap.command('LIST "" "*"')).flatMap((r) => {
      const m = /^\* LIST \(([^)]*)\) (?:"(?:\\.|[^"])*"|NIL) (.+)$/i.exec(r.line);
      if (!m) return [];
      const name = m[2] === '{}' ? quoted(r.literals[0]!.toString('utf8')) : m[2]!.startsWith('"') ? m[2]! : quoted(m[2]!);
      return [{ flags: m[1]!, name }];
    });
    sentName = (folders.find((f) => /\\Sent\b/i.test(f.flags)) ?? folders.find((f) => /^"(Sent Messages|Sent)"$/i.test(f.name)))?.name ?? null;
    return sentName;
  };

  /** 열 수 없는(없는) 메일함이면 null. */
  const examine = async (box: MailBox) => {
    if (selected?.box === box) return selected;
    const name = box === 'inbox' ? 'INBOX' : await sentFolder();
    if (!name) return null;
    selected = null;
    const replies = await imap.command(`EXAMINE ${name}`);
    const validity = replies.map((r) => /\[UIDVALIDITY (\d+)\]/i.exec(r.line)?.[1]).find(Boolean);
    selected = { box, uidValidity: Number(validity ?? 0) };
    return selected;
  };

  const fetchParts = async (box: MailBox, uids: number[], part: string, batch: number): Promise<MailMessage[] | null> => {
    if (uids.length === 0 || !(await examine(box))) return null;
    const found = new Map<number, MailMessage>();
    for (let i = 0; i < uids.length; i += batch) {
      const set = uids.slice(i, i + batch).map((u) => Math.trunc(u)).join(',');
      for (const r of await imap.command(`UID FETCH ${set} (UID INTERNALDATE ${part})`)) {
        const uid = Number(/\bUID (\d+)/i.exec(r.line)?.[1]);
        if (!/^\* \d+ FETCH /i.test(r.line) || !uid || !r.literals[0]) continue;
        const date = new Date(/INTERNALDATE "([^"]+)"/i.exec(r.line)?.[1]?.trim() ?? 0);
        found.set(uid, await parse(uid, date, r.literals[0]));
      }
    }
    return uids.flatMap((uid) => found.get(uid) ?? []);
  };

  return {
    async list(box, query = {}) {
      const folder = await examine(box);
      if (!folder) return { uidValidity: 0, uids: [] };
      const criteria = [
        ...(query.since ? [`SINCE ${day(query.since)}`] : []),
        ...(query.before ? [`BEFORE ${day(query.before)}`] : []),
        ...(query.afterUid !== undefined ? [`UID ${query.afterUid + 1}:*`] : []),
      ];
      // 노드를 거치는 서버와 같게 보낸이·제목에서만 찾는다(본문은 찾지 않는다).
      const replies = query.text
        ? [
            ...(await imap.command(['UID SEARCH CHARSET UTF-8', ...criteria, 'FROM'].join(' '), Buffer.from(query.text, 'utf8'))),
            ...(await imap.command(['UID SEARCH CHARSET UTF-8', ...criteria, 'SUBJECT'].join(' '), Buffer.from(query.text, 'utf8'))),
          ]
        : await imap.command(['UID SEARCH', ...(criteria.length ? criteria : ['ALL'])].join(' '));
      const uids = [...new Set(replies
        .flatMap((r) => (/^\* SEARCH\b/i.test(r.line) ? r.line.slice(8).split(' ') : []))
        .map(Number)
        // `n:*` 는 새것이 없어도 마지막 메일을 낸다.
        .filter((uid) => Number.isInteger(uid) && uid > (query.afterUid ?? 0)))]
        .sort((a, b) => b - a);
      return { uidValidity: folder.uidValidity, uids: uids.slice(0, query.limit ?? SEARCH_LIMIT) };
    },

    async fetch(box, uids) {
      return (await fetchParts(box, uids, `BODY.PEEK[]<0.${MESSAGE_BYTES}>`, FETCH_BATCH)) ?? [];
    },

    async headers(box, uids) {
      return (await fetchParts(box, uids, 'BODY.PEEK[HEADER.FIELDS (MESSAGE-ID IN-REPLY-TO REFERENCES)]', HEADER_BATCH)) ?? [];
    },

    async close() {
      await imap.command('LOGOUT').catch(() => undefined);
      imap.destroy();
    },
  };
}

type PasswordDeps = Pick<FeatureDeps, 'vault'>;

/** `release` 는 노드가 있는 서버에서 옛 앱이 만든 `vault_secret` 기록으로 연결했다는 표시다. */
export type NaverRecord = VaultRecord & { release?: true };

/** 이 서버의 네이버 메일이 노드를 거치는가. */
export const nodeNaver = (deps: Pick<FeatureDeps, 'vault' | 'connect'>): boolean => !!deps.vault?.connected && realNaver(deps.connect.naverImap);

/**
 * 애플리케이션 비밀번호를 연다. 앱이 만든 기록이라 지금 키의 `bind` 서명을 확인한 뒤에만 연다.
 * 키가 바뀌었거나 서명이 틀리면 `reconnect`, 접근이 꺼져 있으면 `locked`.
 */
export async function openAppPassword(deps: PasswordDeps, o: { userId: string; record: VaultRecord; bind: string; signPk: string; keyId: string; context: string }): Promise<string> {
  const bytes = itemBindBytes({ userId: o.userId, recordIds: [o.record.id], sites: [NAVER_SITE], allowPlain: false });
  if (o.record.key_id !== o.keyId || !verifyVaultSignature(o.signPk, bytes, o.bind)) throw new ConnectionClosed('reconnect');
  if (!deps.vault) throw new ConnectionClosed('error');
  try {
    const record = { ...(o.record as NaverRecord) };
    delete record.release;
    return (await deps.vault.release({ userId: o.userId, source: { record }, field: 'value', origin: `https://${NAVER_SITE}`, context: o.context })).value;
  } catch (e) {
    throw new ConnectionClosed(e instanceof VaultError && e.code === 'delegation_absent' ? 'locked' : 'error');
  }
}

type OpenDeps = Pick<FeatureDeps, 'db' | 'redis' | 'push' | 'connect' | 'vault'>;

/**
 * 연결의 계정과 애플리케이션 비밀번호를 연다(접근 기록이 남는다). 실패는 `ConnectionClosed`.
 * 바뀐 암호화 키는 「다시 연결 필요」로 바꾼다.
 */
export async function openNaverPassword(deps: OpenDeps, o: { userId: string; connectionId: string; context: string }): Promise<{ email: string; password: string }> {
  const [row] = await deps.db.select().from(connections).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId), eq(connections.provider, 'naver'))).limit(1);
  if (!row || row.status === 'disconnecting') throw new ConnectionClosed('gone');
  if (row.status === 'reconnect' || !row.keyRecord || !row.bind) throw new ConnectionClosed('reconnect');
  // 노드를 거치기 전에 저장한 연결은 옮기지 않고 다시 연결하게 한다(명세 03 §11).
  if (nodeNaver(deps) && !(row.keyRecord as NaverRecord).release) {
    await markReconnect(deps, o);
    throw new ConnectionClosed('reconnect');
  }
  const [key] = await deps.db.select().from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  try {
    if (!key) throw new ConnectionClosed('reconnect');
    const password = await openAppPassword(deps, { userId: o.userId, record: row.keyRecord as VaultRecord, bind: row.bind, signPk: key.signPk, keyId: key.keyId, context: o.context });
    return { email: row.accountEmail, password };
  } catch (e) {
    if (e instanceof ConnectionClosed && e.reason === 'reconnect') await markReconnect(deps, o);
    throw e instanceof ConnectionClosed ? e : new ConnectionClosed('error');
  }
}

/** 연 비밀번호로 로그인한다. 로그인 거절은 「다시 연결 필요」로 바꾼다. 실패는 `ImapError` 또는 `ConnectionClosed('reconnect')`. */
export async function loginNaver(deps: OpenDeps, o: { userId: string; connectionId: string }, secret: { email: string; password: string }): Promise<NaverMail> {
  try {
    return await imapLogin(deps.connect.naverImap, secret.email, secret.password);
  } catch (e) {
    if (!(e instanceof ImapError && e.code === 'auth')) throw e;
    await markReconnect(deps, o);
    throw new ConnectionClosed('reconnect');
  }
}

/** 노드가 비밀번호를 드는 연결이면 노드를 거치는 메일, 아니면 null. 보내기(`submit`)도 여기로 한다. */
export async function openNodeNaver(deps: OpenDeps, o: { userId: string; connectionId: string; context: string }): Promise<NodeNaver | null> {
  if (!deps.vault?.connected) return null;
  const [row] = await deps.db.select().from(connections).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId), eq(connections.provider, 'naver'))).limit(1);
  const record = row?.keyRecord as VaultRecord | null | undefined;
  if (!row || record?.kind !== 'app_password') return null;
  if (row.status === 'disconnecting') throw new ConnectionClosed('gone');
  if (row.status === 'reconnect') throw new ConnectionClosed('reconnect');
  const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  if (key?.keyId !== record.key_id) {
    await markReconnect(deps, o);
    throw new ConnectionClosed('reconnect');
  }
  const held = await deps.vault.query({ userId: o.userId, keyIds: [record.key_id] }).catch(() => null);
  if (!held) throw new ConnectionClosed('error');
  if (!held.delegations.some((d) => d.present)) throw new ConnectionClosed('locked');
  return nodeNaverMail({ vault: deps.vault, userId: o.userId, record, context: o.context, parse, reconnect: async () => void (await markReconnect(deps, o)) });
}

/**
 * 연결의 메일을 연다(`openGoogleAccess` 의 네이버 짝). 일 하나를 시작할 때 부르고 끝나면 `close` 한다.
 * 실패는 `ConnectionClosed`.
 */
export async function openNaverMail(deps: OpenDeps, o: { userId: string; connectionId: string; context: string }): Promise<NaverMail> {
  const node = await openNodeNaver(deps, o);
  if (node) return node;
  const secret = await openNaverPassword(deps, o);
  try {
    return await loginNaver(deps, o, secret);
  } catch (e) {
    throw e instanceof ConnectionClosed ? e : new ConnectionClosed('error');
  }
}
