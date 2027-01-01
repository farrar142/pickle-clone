// 네이버 메일의 IMAP 어댑터(명세 06 §4·§7·§12, 21 §7). 읽기 전용이다: 보내는 명령은 LOGIN·LIST·EXAMINE·UID SEARCH·
// UID FETCH(BODY.PEEK)·LOGOUT 뿐이다. 보내기는 `smtp.ts`(노드를 거치는 서버는 `imapNode.ts`). 메일 글·주소·비밀번호는 로그에 남기지 않는다.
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
/** 첨부를 받을 때 통째로 가져오는 원문의 한도(20MB 첨부의 base64 와 머리말). */
export const FULL_MESSAGE_BYTES = 50 * 1024 * 1024;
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
  cc: MailAddress[];
  /** `Reply-To` 머리말. */
  answerTo: MailAddress[];
  /** `References` 의 id. */
  references: string[];
}

export interface MailFile {
  name: string;
  mime: string;
  data: Uint8Array;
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
  /** 각각 보낸이·제목에 든 낱말. */
  from?: string;
  subject?: string;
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
  /** [uids] 가운데 첨부가 있는 것. */
  withFiles(box: MailBox, uids: number[]): Promise<number[]>;
  /** 첨부 파일. 원문이 너무 크면 `tooBig` 에 크기만. */
  files(box: MailBox, uid: number): Promise<MailFile[] | { tooBig: number }>;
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
  private chunks: Buffer[] = [];
  private waiting = 0;
  /** 이번 명령이 받을 수 있는 리터럴의 크기. */
  maxLiteral = MAX_LITERAL;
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
    if (this.literal !== null && this.buffer.length + this.waiting + chunk.length < this.literal) {
      this.chunks.push(chunk);
      this.waiting += chunk.length;
      return;
    }
    this.buffer = Buffer.concat([this.buffer, ...this.chunks, chunk]);
    this.chunks = [];
    this.waiting = 0;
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
        if (this.literal > this.maxLiteral) return this.fail();
        this.partial.line += `${line.slice(0, size.index)}{}`;
        continue;
      }
      this.replies.push({ line: this.partial.line + line, literals: this.partial.literals });
      this.partial = { line: '', literals: [] };
      this.wake?.();
    }
    if (this.buffer.length > Math.max(MAX_BUFFER, this.maxLiteral * 2)) this.fail();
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

  /** `Buffer` 조각은 리터럴로 보낸다. 태그 없는 답들과 끝의 태그 답을 돌려준다. `NO`·`BAD` 는 던진다. */
  async command(...parts: Array<string | Buffer>): Promise<Reply[]> {
    const tag = `a${++this.tag}`;
    let next = 0;
    /** 다음 리터럴 앞까지 보낸다. */
    const write = (prefix: Buffer[]) => {
      const out = prefix;
      for (; next < parts.length; next++) {
        const part = parts[next]!;
        if (typeof part === 'string') {
          out.push(Buffer.from(next === 0 ? part : ` ${part}`));
          continue;
        }
        out.push(Buffer.from(` {${part.length}}`));
        break;
      }
      this.socket.write(Buffer.concat([...out, Buffer.from('\r\n')]));
    };
    write([Buffer.from(`${tag} `)]);
    const out: Reply[] = [];
    for (;;) {
      const reply = await this.next();
      if (next < parts.length && reply.line.startsWith('+')) {
        const literal = parts[next++] as Buffer;
        write([literal]);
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
      const first = parts[0] as string;
      throw new ImapError(first.startsWith('LOGIN ') && status.startsWith('NO') ? 'auth' : 'protocol');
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
    cc: addresses(mail?.cc),
    answerTo: addresses(mail?.replyTo),
    references: messageIds(mail?.references),
  };
}

/** 로그인까지 한 메일. 실패는 `ImapError`. */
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

  const setOf = (uids: number[]) => uids.map((u) => Math.trunc(u)).join(',');
  const search = async (criteria: Array<string | Buffer>) =>
    (await imap.command(...criteria))
      .flatMap((r) => (/^\* SEARCH\b/i.test(r.line) ? r.line.slice(8).split(' ') : []))
      .map(Number)
      .filter((uid) => Number.isInteger(uid) && uid > 0);

  const fetchParts = async (box: MailBox, uids: number[], part: string, batch: number): Promise<MailMessage[] | null> => {
    if (uids.length === 0 || !(await examine(box))) return null;
    const found = new Map<number, MailMessage>();
    for (let i = 0; i < uids.length; i += batch) {
      const set = setOf(uids.slice(i, i + batch));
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
      // 노드를 거치는 서버와 같게 `text` 는 보낸이·제목에서만 찾는다(본문은 찾지 않는다).
      const find = (...words: Array<string | Buffer>) =>
        search(words.length || criteria.length ? ['UID SEARCH CHARSET UTF-8', ...criteria, ...words] : ['UID SEARCH ALL']);
      const both = [['FROM', query.from], ['SUBJECT', query.subject]] as const;
      const literals = both.flatMap(([key, value]) => (value ? [key, Buffer.from(value, 'utf8')] : []));
      const text = query.text ? Buffer.from(query.text, 'utf8') : null;
      const got = text ? [...(await find(...literals, 'FROM', text)), ...(await find(...literals, 'SUBJECT', text))] : await find(...literals);
      // `n:*` 는 새것이 없어도 마지막 메일을 낸다.
      const uids = [...new Set(got.filter((uid) => uid > (query.afterUid ?? 0)))]
        .sort((a, b) => b - a);
      return { uidValidity: folder.uidValidity, uids: uids.slice(0, query.limit ?? SEARCH_LIMIT) };
    },

    async fetch(box, uids) {
      return (await fetchParts(box, uids, `BODY.PEEK[]<0.${MESSAGE_BYTES}>`, FETCH_BATCH)) ?? [];
    },

    async headers(box, uids) {
      return (await fetchParts(box, uids, 'BODY.PEEK[HEADER.FIELDS (MESSAGE-ID IN-REPLY-TO REFERENCES)]', HEADER_BATCH)) ?? [];
    },

    async withFiles(box, uids) {
      if (uids.length === 0 || !(await examine(box))) return [];
      const found = new Set<number>();
      for (let i = 0; i < uids.length; i += HEADER_BATCH) {
        for (const r of await imap.command(`UID FETCH ${setOf(uids.slice(i, i + HEADER_BATCH))} (UID BODYSTRUCTURE)`)) {
          if (/"(attachment|filename\*?)"/i.test(r.line)) found.add(Number(/\bUID (\d+)/i.exec(r.line)?.[1]));
        }
      }
      return uids.filter((uid) => found.has(uid));
    },

    async files(box, uid) {
      if (!(await examine(box))) return [];
      const size = (await imap.command(`UID FETCH ${setOf([uid])} (UID RFC822.SIZE)`)).map((r) => Number(/RFC822\.SIZE (\d+)/i.exec(r.line)?.[1])).find((n) => n > 0);
      if (!size) return [];
      if (size > FULL_MESSAGE_BYTES) return { tooBig: size };
      imap.maxLiteral = FULL_MESSAGE_BYTES;
      try {
        const raw = (await imap.command(`UID FETCH ${setOf([uid])} (UID BODY.PEEK[])`)).find((r) => r.literals[0])?.literals[0];
        return raw ? await filesOf(raw) : [];
      } finally {
        imap.maxLiteral = MAX_LITERAL;
      }
    },

    async close() {
      await imap.command('LOGOUT').catch(() => undefined);
      imap.destroy();
    },
  };
}

async function filesOf(raw: Buffer): Promise<MailFile[]> {
  const mail = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' });
  return mail.attachments
    .filter((a) => a.disposition === 'attachment' || a.filename)
    .map((a) => ({ name: a.filename || 'attachment', mime: a.mimeType, data: new Uint8Array(a.content as ArrayBuffer) }));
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
  return releaseRecord(deps, o);
}

async function releaseRecord(deps: PasswordDeps, o: { userId: string; record: VaultRecord; context: string }): Promise<string> {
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
  if (row.status === 'reconnect' || !row.keyRecord || (!row.bind && !row.serverSealed)) throw new ConnectionClosed('reconnect');
  // 노드를 거치기 전에 저장한 연결은 옮기지 않고 다시 연결하게 한다(명세 03 §11).
  if (nodeNaver(deps) && !(row.keyRecord as NaverRecord).release) {
    await markReconnect(deps, o);
    throw new ConnectionClosed('reconnect');
  }
  const [key] = await deps.db.select().from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  try {
    if (!key) throw new ConnectionClosed('reconnect');
    const record = row.keyRecord as VaultRecord;
    // 서버가 만든 기록에는 앱의 서명이 없다. 그 밖에는 서명을 확인한 뒤에만 연다.
    if (row.serverSealed && record.key_id !== key.keyId) throw new ConnectionClosed('reconnect');
    const password = row.serverSealed
      ? await releaseRecord(deps, { userId: o.userId, record, context: o.context })
      : await openAppPassword(deps, { userId: o.userId, record, bind: row.bind!, signPk: key.signPk, keyId: key.keyId, context: o.context });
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
  return nodeNaverMail({ vault: deps.vault, userId: o.userId, record, context: o.context, parse, filesOf, reconnect: async () => void (await markReconnect(deps, o)) });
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
