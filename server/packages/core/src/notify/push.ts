import { localizeDeep, type NoticePushData, type PeerPushData, type TaskProgressPushData } from '@pickle/protocol';
import { createSign } from 'node:crypto';
import { eq, isNotNull, isNull, and } from 'drizzle-orm';
import { devices, liveActivities, users, type Db } from '@pickle/db';
import { eventChannel } from '@pickle/events';
import type { Redis } from 'ioredis';
import { gatedPush } from './gate.js';

/** 작업 끝 푸시 하나(명세 §11). 앱이 이 데이터로 알림을 만들고, 누르면 `cardId` 가 있는 채팅으로 간다. */
export interface TaskDonePush {
  userId: string;
  taskId: string;
  cardId: string;
  title: string;
  ok: boolean;
  /** 결과 한 줄. */
  summary: string;
}

/** 허락 요청 푸시 하나(둘째 조각 명세 §9). 끄는 설정은 없다. */
export interface PermissionPush extends PushOptions {
  userId: string;
  requestId: string;
  taskId: string;
  /** 허락 카드. 알림을 누르면 이 카드의 말풍선으로 간다. */
  cardId: string;
  /** 카드 제목 한 줄. */
  title: string;
  /** 입력 대기: 알림 제목이 「입력이 필요해요」다. */
  input?: boolean;
  /** 고르기 카드(명세 20 §2): 「선택이 필요해요」. 옛 앱은 입력 대기로 보인다. */
  choice?: boolean;
}

/** 피클끼리 대화의 알림(명세 05 §10). 상대의 글은 넣지 않는다. */
export interface PeerPush extends PushOptions {
  userId: string;
  errandId: string;
  /** 누르면 이 카드의 말풍선으로 간다. 카드가 없으면 빈 글. */
  cardId: string;
  /** `ask` 는 질문·확인(상대마다 하루 한도), `start` 는 상대가 건 대화의 시작. */
  kind: 'ask' | 'result' | 'start';
  title: string;
  body: string;
}

export function peerDataOf(p: PeerPush): PeerPushData {
  return { type: 'peer', errandId: p.errandId, cardId: p.cardId, title: p.title, body: p.body, ...(p.kind === 'start' ? { start: '1' } : {}), ...(p.kind === 'ask' ? { ask: '1' } : {}) };
}

/** 시한이 있는 알림의 남은 시간. 그 안에 기기에 닿지 않으면 FCM 이 버린다. 없으면 FCM 기본(4주). */
export interface PushOptions {
  ttlMs?: number;
  /** 이 알림이 대화에 올라온 글 때문인가. 비우면 종류로 정한다([CHAT_NOTICES]). 대화 알림을 끄면 보내지 않는다. */
  chatPost?: boolean;
}

/** 늘 대화에 올라온 글을 알리는 종류. `phone` 은 걸려 옴·주인 질문도 있어 결과를 보내는 쪽이 적는다. */
const CHAT_NOTICES: ReadonlySet<string> = new Set(['briefing', 'schedule', 'connection', 'nearby', 'suggestion']);

/** 발송기. 실제(FCM)와 가짜(시험·자격 없음)가 같은 모양. 실패해도 던지지 않는다. */
export interface PushSender {
  /** 사용자가 작업 끝 알림을 껐으면 보내지 않는다. */
  sendTaskDone(p: TaskDonePush): Promise<void>;
  sendPermissionRequest(p: PermissionPush): Promise<void>;
  sendPeer?(p: PeerPush): Promise<void>;
  /** 브리핑·예약 알림·연결 알림. 본문은 고정 문구다. */
  sendNotice?(userId: string, data: NoticePushData & { body?: string }, opts?: PushOptions): Promise<void>;
  /** 작업 진행 알림(명세 20 §3). 끈 설정 때문에 보내지 않았으면 false. */
  progress?(data: TaskProgressPushData, opts: ProgressOptions): Promise<boolean>;
}

export interface ProgressOptions extends PushOptions {
  /** 휴대폰을 깨워서라도 바로 닿아야 하는 것만. */
  priority: 'HIGH' | 'NORMAL';
}

export const noopPush: PushSender = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {} };

/** FCM 데이터 메시지 본문(값은 모두 문자열이어야 한다). */
export function dataOf(p: TaskDonePush): Record<string, string> {
  return { type: 'task_done', taskId: p.taskId, cardId: p.cardId, title: p.title, status: p.ok ? 'succeeded' : 'failed', summary: p.summary };
}

export function permissionDataOf(p: PermissionPush): Record<string, string> {
  return { type: 'permission_request', requestId: p.requestId, taskId: p.taskId, cardId: p.cardId, title: p.title, ...(p.input ? { input: '1' } : {}), ...(p.choice ? { choice: '1' } : {}) };
}

/** 알림은 마크다운을 그리지 않는다: 제목·목록 표시, 강조, 코드, 링크 기호를 걷어 낸다. `3*4`·`file_name` 은 둔다. */
function plainLine(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[^\w*])\*(?=\S)([^*]*[^\s*])\*(?![\w*])/g, '$1$2');
}

/** 결과 한 줄: 글이 있는 첫 줄만 마크다운 기호를 빼고, 길면 자른다. */
export function oneLine(text: string, max = 80): string {
  const first = text.split(/\r?\n/).map(plainLine).find((l) => /[^\s\-*_=]/.test(l)) ?? '';
  const flat = first.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** 서비스 계정 JSON 이 비었으면 null(푸시 안 함). 깨졌으면 로그만 남기고 null. */
export function parseServiceAccount(raw: string | undefined, name = 'FCM_SERVICE_ACCOUNT_JSON'): ServiceAccount | null {
  if (!raw || !raw.trim()) return null;
  try {
    const j = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as Partial<ServiceAccount>;
    if (!j.project_id || !j.client_email || !j.private_key) throw new Error('필드 부족');
    return j as ServiceAccount;
  } catch (e) {
    console.warn(`[push] ${name} 을 읽지 못했다 — 쓰지 않는다`, e instanceof Error ? e.message : e);
    return null;
  }
}

export interface FcmOptions {
  db: Db;
  account: ServiceAccount;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** 다시 보내기 사이의 기다림(시험용). */
  sleep?: (ms: number) => Promise<unknown>;
}

/** 다시 보내기 전에 기다리는 시간. 길이 + 1 번 시도한다. */
export const PUSH_RETRY_DELAYS_MS: readonly number[] = [500, 2_000];
/** 요청 하나의 상한. */
const PUSH_TIMEOUT_MS = 5_000;

/** Node 의 `fetch failed` 는 까닭을 `cause` 에 숨긴다(`ENOTFOUND`·`ECONNRESET` 등). */
function causeOf(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const c = e.cause as { code?: string; message?: string } | undefined;
  return c ? `${e.message}: ${c.code ?? c.message ?? String(c)}` : e.message;
}

/** 알림 종류마다의 데이터를 만든다. 어디로 보낼지는 [transport] 가 정한다. */
abstract class DataPush implements PushSender {
  constructor(protected readonly db: Db) {}

  protected abstract transport(userId: string, taskId: string, dataFor: () => Promise<Record<string, string> | null>, opts?: PushOptions & Partial<ProgressOptions> & { progress?: boolean }): Promise<void>;

  /** `update` 는 「모든 알림」과 「작업 진행」이 모두 켜졌을 때만. 이미 띄운 것을 끝내는 `ended` 는 늘 보낸다. */
  async progress(data: TaskProgressPushData, opts: ProgressOptions): Promise<boolean> {
    let sent = false;
    await this.transport(data.userId, data.taskId, async () => {
      const [u] = await this.db.select({ all: users.notifyAll, progress: users.notifyProgress, chat: users.notifyChat, locale: users.locale, deletedAt: users.deletedAt }).from(users).where(eq(users.id, data.userId)).limit(1);
      if (!data.ended && !(u && u.all && u.progress && u.chat && !u.deletedAt)) return null;
      sent = true;
      const out = data as unknown as Record<string, string>;
      return u ? localizeDeep(u.locale, out, true) : out;
    }, { ...opts, progress: true });
    return sent;
  }

  /** 「모든 알림」을 끈 사용자에게는 보내지 않는다(명세 16 §10). 떠 있는 진행 중 알림을 지우는 `ended` 는 번역해서 보낸다. */
  private send(userId: string, taskId: string, dataFor: () => Promise<Record<string, string> | null>, opts?: PushOptions): Promise<void> {
    return this.transport(userId, taskId, async () => {
      const data = await dataFor();
      if (!data) return data;
      const [u] = await this.db.select({ on: users.notifyAll, locale: users.locale }).from(users).where(eq(users.id, userId)).limit(1);
      if (data.ended) return u ? localizeDeep(u.locale, data, true) : data;
      return u?.on ? localizeDeep(u.locale, data, true) : null;
    }, opts);
  }

  async sendTaskDone(p: TaskDonePush): Promise<void> {
    await this.send(p.userId, p.taskId, async () => {
      // 설정은 보내는 때에 읽는다: 작업 중에 끈 것도 반영된다.
      const [u] = await this.db.select({ on: users.notifyTaskDone, chat: users.notifyChat }).from(users).where(eq(users.id, p.userId)).limit(1);
      return u?.on && u.chat ? dataOf(p) : null;
    });
  }

  async sendPermissionRequest(p: PermissionPush): Promise<void> {
    await this.send(p.userId, p.taskId, async () => permissionDataOf(p), p);
  }

  /** 설정·한도는 부르는 쪽이 본다. */
  async sendPeer(p: PeerPush): Promise<void> {
    await this.send(p.userId, p.errandId, async () => ({ ...peerDataOf(p) }) as Record<string, string>, p);
  }

  async sendNotice(userId: string, data: NoticePushData & { body?: string }, opts?: PushOptions): Promise<void> {
    await this.send(userId, data.type, async () => {
      if (opts?.chatPost ?? CHAT_NOTICES.has(data.type)) {
        const [u] = await this.db.select({ chat: users.notifyChat }).from(users).where(eq(users.id, userId)).limit(1);
        if (!u?.chat) return null;
      }
      return { ...data } as Record<string, string>;
    }, opts);
  }
}

/** 알림으로 띄우지 않고 잠금 화면 현황(Live Activity)이나 떠 있는 표시만 고치는 것. */
const LIVE_ONLY: ReadonlySet<string> = new Set(['task_progress', 'phone_live']);

/**
 * 아이폰에 얹는 APNs 값(명세 13 「푸시」). 알림 글은 내용 없는 고정 문구(앱의 `push_new`)이고,
 * 알림 서비스 확장이 `data` 로 내용을 채운다.
 */
export function apnsOf(data: Record<string, string>, ttlMs: number | undefined, now: number) {
  const collapse = data.requestId ?? data.taskId ?? data.errandId ?? data.phoneCallId ?? data.scheduleId ?? data.connectionId ?? data.type ?? 'notice';
  return {
    headers: {
      'apns-priority': data.type === 'permission_request' ? '10' : '5',
      'apns-collapse-id': collapse.slice(0, 64),
      ...(ttlMs === undefined ? {} : { 'apns-expiration': String(Math.floor((now + Math.max(0, ttlMs)) / 1000)) }),
    },
    payload: { aps: { alert: { 'loc-key': 'push_new' }, 'mutable-content': 1, sound: 'default' } },
  };
}

/** 잠금 화면 현황 하나를 고치거나 끝내는 APNs 값. */
export function liveApnsOf(data: Record<string, string>, now: number) {
  const dismissAt = Number(data.dismissAt);
  return {
    headers: { 'apns-priority': data.state === 'running' ? '5' : '10' },
    payload: {
      aps: {
        timestamp: Math.floor(now / 1000),
        event: data.ended ? 'end' : 'update',
        'content-state': {
          state: data.state ?? 'running',
          title: data.title ?? '',
          body: data.body ?? '',
          // 단계(몇 중 몇)는 현황이 수로 읽는다.
          ...(data.segments ? { segments: data.segments.split(',').map(Number), done: Number(data.done ?? 0) } : {}),
        },
        // 취소·거절한 것은 바로 지운다.
        ...(data.ended && (dismissAt || data.state === 'removed') ? { 'dismissal-date': Math.floor((dismissAt || now) / 1000) } : {}),
      },
    },
  };
}

/** FCM HTTP v1 로 보낸다(서비스 계정 JWT → 액세스 토큰 → messages:send). 기기마다 한 번. */
export class FcmPush extends DataPush {
  private token: { value: string; expiresAt: number } | null = null;
  constructor(private readonly o: FcmOptions) {
    super(o.db);
  }

  /**
   * 연결 실패·시간 초과·429·5xx 는 다시 보낸다(#269). 응답만 잃고 다시 보내 두 번 닿아도 앱은 작업·요청 id 로 알림 하나를 덮어쓴다.
   * 실패마다 주소(호스트)·걸린 시간·까닭을 남긴다.
   */
  private async post(url: string, init: RequestInit, taskId: string): Promise<Response> {
    const sleep = this.o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const host = new URL(url).host;
    for (let attempt = 0; ; attempt += 1) {
      const delay = PUSH_RETRY_DELAYS_MS[attempt];
      const startedAt = Date.now();
      try {
        const res = await (this.o.fetchFn ?? fetch)(url, { ...init, signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) });
        if (delay === undefined || (res.status !== 429 && res.status < 500)) return res;
        console.warn('[worker] 푸시 요청 다시 보냄', { taskId, host, ms: Date.now() - startedAt, attempt: attempt + 1, status: res.status });
      } catch (e) {
        console.warn('[worker] 푸시 요청 실패', { taskId, host, ms: Date.now() - startedAt, attempt: attempt + 1, cause: causeOf(e) });
        if (delay === undefined) throw e;
      }
      await sleep(delay);
    }
  }

  private async accessToken(taskId: string): Promise<string> {
    const now = (this.o.now ?? Date.now)();
    if (this.token && this.token.expiresAt - 60_000 > now) return this.token.value;
    const { account } = this.o;
    const uri = account.token_uri ?? 'https://oauth2.googleapis.com/token';
    const iat = Math.floor(now / 1000);
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = b64u(JSON.stringify({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: uri, iat, exp: iat + 3600 }));
    const sig = createSign('RSA-SHA256').update(`${head}.${claim}`).sign(account.private_key).toString('base64url');
    const res = await this.post(uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }),
    }, taskId);
    if (!res.ok) throw new Error(`FCM 토큰 발급 실패 ${res.status}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, expiresAt: now + j.expires_in * 1000 };
    return j.access_token;
  }

  /** 사용자의 토큰 있는 기기마다 보낸다. `dataFor` 가 null 이면 보내지 않는다. */
  protected async transport(userId: string, taskId: string, dataFor: () => Promise<Record<string, string> | null>, { ttlMs, priority = 'HIGH', progress = false }: PushOptions & Partial<ProgressOptions> & { progress?: boolean } = {}): Promise<void> {
    // FCM HTTP v1 의 `ttl` 은 초 단위 글이다. 0 은 지금 닿지 않으면 버린다.
    const android = { priority, ...(ttlMs === undefined ? {} : { ttl: `${Math.max(0, Math.floor(ttlMs / 1000))}s` }) };
    try {
      const data = await dataFor();
      if (!data) return;
      const live = LIVE_ONLY.has(data.type ?? '');
      const liveKey = data.taskId ?? data.phoneCallId;
      const activities = live && liveKey
        ? await this.o.db
            .select({ id: devices.id, token: devices.fcmToken, activity: liveActivities.token })
            .from(liveActivities)
            .innerJoin(devices, and(eq(devices.id, liveActivities.deviceId), eq(devices.userId, liveActivities.userId)))
            .where(and(eq(liveActivities.userId, userId), eq(liveActivities.key, liveKey), isNotNull(devices.fcmToken)))
        : [];
      const found = await this.o.db.select({ id: devices.id, token: devices.fcmToken, platform: devices.platform }).from(devices).where(and(eq(devices.userId, userId), isNotNull(devices.fcmToken), ...(progress ? [eq(devices.taskProgress, true)] : [])));
      const now = (this.o.now ?? Date.now)();
      const rows: { id: string; token: string | null; activity?: string; message: Record<string, unknown> }[] = [
        ...activities.map((a) => ({ id: a.id, token: a.token, activity: a.activity, message: { token: a.token, apns: { live_activity_token: a.activity, ...liveApnsOf(data, now) } } })),
        ...found.flatMap((d): { id: string; token: string | null; message: Record<string, unknown> }[] => {
          if (d.platform !== 'ios') return [{ id: d.id, token: d.token, message: { token: d.token, data, android } }];
          // 아이폰은 데이터만 담은 푸시가 닿는다는 보장이 없어, 띄울 것만 알림으로 보낸다.
          return live || data.ended ? [] : [{ id: d.id, token: d.token, message: { token: d.token, data, apns: apnsOf(data, ttlMs, now) } }];
        }),
      ];
      if (data.ended && activities.length > 0) await this.o.db.delete(liveActivities).where(and(eq(liveActivities.userId, userId), eq(liveActivities.key, liveKey!)));
      if (rows.length === 0) return;
      const access = await this.accessToken(taskId);
      const url = `https://fcm.googleapis.com/v1/projects/${this.o.account.project_id}/messages:send`;
      for (const r of rows) {
        // 한 기기가 끝내 실패해도 다음 기기에는 보낸다.
        try {
          const res = await this.post(url, {
            method: 'POST',
            headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
            body: JSON.stringify({ message: r.message }),
          }, taskId);
          if ((res.status === 404 || res.status === 410) && r.activity) {
            // 끝난 현황의 토큰일 수 있어 기기의 푸시 토큰은 두고 현황만 지운다.
            await this.o.db.delete(liveActivities).where(and(eq(liveActivities.deviceId, r.id), eq(liveActivities.token, r.activity)));
          } else if (res.status === 404 || res.status === 410) {
            // 등록이 풀린 토큰은 지운다.
            await this.o.db.update(devices).set({ fcmToken: null }).where(and(eq(devices.id, r.id), eq(devices.fcmToken, r.token!)));
          } else if (!res.ok) {
            console.warn('[worker] FCM 발송 실패', { status: res.status, taskId });
          }
        } catch (e) {
          console.warn('[worker] 푸시 발송 오류', { taskId }, causeOf(e));
        }
      }
    } catch (e) {
      console.warn('[worker] 푸시 발송 오류', { taskId }, causeOf(e));
    }
  }
}

/** 앱이 붙어 있는 WebSocket 으로 보낸다. 붙어 있지 않으면 사라진다(카드와 결과는 앱을 열면 보인다). */
export class SocketPush extends DataPush {
  constructor(db: Db, private readonly redis: Redis) {
    super(db);
  }

  protected async transport(userId: string, taskId: string, dataFor: () => Promise<Record<string, string> | null>): Promise<void> {
    try {
      const data = await dataFor();
      if (!data) return;
      await this.redis.publish(eventChannel(userId), JSON.stringify({ type: 'push', ts: new Date().toISOString(), payload: { data } }));
    } catch (e) {
      console.warn('[worker] 푸시 발송 오류', { taskId }, causeOf(e));
    }
  }
}

/**
 * 푸시 토큰이 없는 아이폰 빌드를 쓰는 사람에게는, 앱이 켜져 있는 동안의 알림을 WebSocket 으로도 보낸다.
 * 통화 진행(`phone_live`)은 토큰이 있어도 보낸다: 잠금 화면 현황은 앱이 켜져 있을 때 만든다.
 */
export class IosSocketPush extends SocketPush {
  protected override async transport(userId: string, taskId: string, dataFor: () => Promise<Record<string, string> | null>): Promise<void> {
    await super.transport(userId, taskId, async () => {
      const data = await dataFor();
      const token = data?.type === 'phone_live' ? undefined : isNull(devices.fcmToken);
      const [phone] = await this.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, userId), eq(devices.platform, 'ios'), token)).limit(1);
      return phone ? data : null;
    });
  }
}

/** 둘 다 보낸다. 같은 알림이 두 번 닿아도 앱은 작업·요청 id 로 하나를 덮어쓴다. */
function both(a: PushSender, b: PushSender): PushSender {
  return {
    sendTaskDone: async (p) => void (await Promise.all([a.sendTaskDone(p), b.sendTaskDone(p)])),
    sendPermissionRequest: async (p) => void (await Promise.all([a.sendPermissionRequest(p), b.sendPermissionRequest(p)])),
    sendPeer: async (p) => void (await Promise.all([a.sendPeer?.(p), b.sendPeer?.(p)])),
    sendNotice: async (userId, data, opts) => void (await Promise.all([a.sendNotice?.(userId, data, opts), b.sendNotice?.(userId, data, opts)])),
    progress: async (data, opts) => (await Promise.all([a.progress?.(data, opts), b.progress?.(data, opts)])).some(Boolean),
  };
}

/**
 * 서비스 계정이 있으면 FCM, 없으면 WebSocket(`redis` 가 없으면 아무것도 안 함).
 * `PUSH_OVER_SOCKET=1` 이면 FCM 이 있어도 함께 보낸다: Firebase 없이 빌드한 앱도 켜져 있는 동안은 알림을 받는다.
 * 작업 진행 알림은 그 값과 무관하게 소켓에도 늘 보낸다(앱이 `seq` 로 겹친 것을 버린다).
 * 보내는 발송기는 모두 조용한 시간 관문(`automation/gate.ts`)을 지난다.
 */
export function createPush(db: Db, env: NodeJS.ProcessEnv = process.env, redis?: Redis): PushSender {
  const account = parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON);
  const socket = redis ? new SocketPush(db, redis) : null;
  if (!account) {
    console.warn(`[worker] FCM_SERVICE_ACCOUNT_JSON 이 없다 — ${socket ? '켜져 있는 앱에만 알린다' : '푸시를 보내지 않는다'}`);
    return socket ? gatedPush(db, socket) : noopPush;
  }
  const fcm = new FcmPush({ db, account });
  if (!socket) return gatedPush(db, fcm);
  const all = both(fcm, socket);
  return gatedPush(db, env.PUSH_OVER_SOCKET === '1' ? all : { ...both(fcm, new IosSocketPush(db, redis!)), progress: all.progress });
}
