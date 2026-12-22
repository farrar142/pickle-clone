import { createSign } from 'node:crypto';
import { eq, isNotNull, and } from 'drizzle-orm';
import { devices, users, type Db } from '@pickle/db';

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
export interface PermissionPush {
  userId: string;
  requestId: string;
  taskId: string;
  /** 허락 카드. 알림을 누르면 이 카드의 말풍선으로 간다. */
  cardId: string;
  /** 카드 제목 한 줄. */
  title: string;
}

/** 발송기. 실제(FCM)와 가짜(시험·자격 없음)가 같은 모양. 실패해도 던지지 않는다. */
export interface PushSender {
  /** 사용자가 작업 끝 알림을 껐으면 보내지 않는다. */
  sendTaskDone(p: TaskDonePush): Promise<void>;
  sendPermissionRequest(p: PermissionPush): Promise<void>;
}

export const noopPush: PushSender = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {} };

/** FCM 데이터 메시지 본문(값은 모두 문자열이어야 한다). */
export function dataOf(p: TaskDonePush): Record<string, string> {
  return { type: 'task_done', taskId: p.taskId, cardId: p.cardId, title: p.title, status: p.ok ? 'succeeded' : 'failed', summary: p.summary };
}

export function permissionDataOf(p: PermissionPush): Record<string, string> {
  return { type: 'permission_request', requestId: p.requestId, taskId: p.taskId, cardId: p.cardId, title: p.title };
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

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** 서비스 계정 JSON 이 비었으면 null(푸시 안 함). 깨졌으면 로그만 남기고 null. */
export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  if (!raw || !raw.trim()) return null;
  try {
    const j = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as Partial<ServiceAccount>;
    if (!j.project_id || !j.client_email || !j.private_key) throw new Error('필드 부족');
    return j as ServiceAccount;
  } catch (e) {
    console.warn('[worker] FCM_SERVICE_ACCOUNT_JSON 을 읽지 못했다 — 푸시를 보내지 않는다', e instanceof Error ? e.message : e);
    return null;
  }
}

export interface FcmOptions {
  db: Db;
  account: ServiceAccount;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** 연결 실패·5xx·429 뒤 다시 보내기 전의 대기(길이가 다시 하는 횟수). 시험에서 당긴다. */
  retryDelaysMs?: number[];
}

const REQUEST_TIMEOUT_MS = 10_000;

/** `fetch failed` 는 까닭이 `cause` 에만 있다. */
const causeOf = (e: unknown): string => {
  const c = (e as { cause?: { code?: string; message?: string } } | null)?.cause;
  return c?.code ?? c?.message ?? (e instanceof Error ? e.message : String(e));
};

/** FCM HTTP v1 로 보낸다(서비스 계정 JWT → 액세스 토큰 → messages:send). 기기마다 한 번. */
export class FcmPush implements PushSender {
  private token: { value: string; expiresAt: number } | null = null;
  constructor(private readonly o: FcmOptions) {}

  /** 잠깐의 연결 실패로 알림이 사라지지 않게 다시 보낸다. 실패마다 어느 주소에 몇 ms 걸렸는지 남긴다(#268). */
  private async post(url: string, init: RequestInit, taskId: string): Promise<Response> {
    const delays = this.o.retryDelaysMs ?? [500, 2_000];
    for (let attempt = 0; ; attempt += 1) {
      const started = Date.now();
      const last = attempt >= delays.length;
      try {
        const res = await (this.o.fetchFn ?? fetch)(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (last || (res.status < 500 && res.status !== 429)) return res;
        console.warn('[worker] 푸시 요청 실패', { taskId, url, ms: Date.now() - started, attempt: attempt + 1, status: res.status });
      } catch (e) {
        console.warn('[worker] 푸시 요청 실패', { taskId, url, ms: Date.now() - started, attempt: attempt + 1, cause: causeOf(e) });
        if (last) throw e;
      }
      await new Promise((r) => setTimeout(r, delays[attempt]));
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

  async sendTaskDone(p: TaskDonePush): Promise<void> {
    await this.send(p.userId, p.taskId, async () => {
      // 설정은 보내는 때에 읽는다: 작업 중에 끈 것도 반영된다.
      const [u] = await this.o.db.select({ on: users.notifyTaskDone }).from(users).where(eq(users.id, p.userId)).limit(1);
      return u?.on ? dataOf(p) : null;
    });
  }

  async sendPermissionRequest(p: PermissionPush): Promise<void> {
    await this.send(p.userId, p.taskId, async () => permissionDataOf(p));
  }

  /** 사용자의 토큰 있는 기기마다 보낸다. `dataFor` 가 null 이면 보내지 않는다. */
  private async send(userId: string, taskId: string, dataFor: () => Promise<Record<string, string> | null>): Promise<void> {
    try {
      const data = await dataFor();
      if (!data) return;
      const rows = await this.o.db.select({ id: devices.id, token: devices.fcmToken }).from(devices).where(and(eq(devices.userId, userId), isNotNull(devices.fcmToken)));
      if (rows.length === 0) return;
      const access = await this.accessToken(taskId);
      const url = `https://fcm.googleapis.com/v1/projects/${this.o.account.project_id}/messages:send`;
      for (const r of rows) {
        const res = await this.post(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
          body: JSON.stringify({ message: { token: r.token, data, android: { priority: 'HIGH' } } }),
        }, taskId).catch(() => null); // 한 기기의 실패가 남은 기기를 막지 않는다(까닭은 post 가 남겼다).
        if (!res) continue;
        if (res.status === 404 || res.status === 410) {
          // 등록이 풀린 토큰은 지운다.
          await this.o.db.update(devices).set({ fcmToken: null }).where(and(eq(devices.id, r.id), eq(devices.fcmToken, r.token!)));
        } else if (!res.ok) {
          console.warn('[worker] FCM 발송 실패', { status: res.status, taskId });
        }
      }
    } catch (e) {
      console.warn('[worker] 푸시 발송 오류', { taskId }, e instanceof Error ? e.message : e);
    }
  }
}

/** env 에 서비스 계정이 없으면 아무것도 안 하는 발송기(로그 한 줄). */
export function createPush(db: Db, env: NodeJS.ProcessEnv = process.env): PushSender {
  const account = parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON);
  if (!account) {
    console.warn('[worker] FCM_SERVICE_ACCOUNT_JSON 이 없다 — 푸시를 보내지 않는다');
    return noopPush;
  }
  return new FcmPush({ db, account });
}
