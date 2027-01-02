import type { ReplyQuote } from './remaining.js';
import type { CallEndReason, CallStatus, PhoneCallStatus } from './calls.js';
import type { PickleLook } from './look.js';
import type { UsageResponse } from './usage.js';
import { validateEventSchema } from './schemas.js';

export const SERVER_EVENT_TYPES = [
  'hello', 'message.created', 'message.updated', 'message.ack', 'message.receipt', 'status.changed', 'pickle.ready', 'card.created', 'card.patch', 'artifact.created', 'artifact.deleted', 'device.request', 'autonomy.changed', 'contacts.changed', 'peer.changed', 'connection.updated', 'connection.failed', 'schedule.updated', 'memory.updated', 'call.changed', 'phone.changed', 'phone.line', 'pc.status', 'push', 'transfer.changed', 'messages.rewound', 'pickle.look', 'mcp.changed', 'usage.changed',
] as const;
export const CLIENT_EVENT_TYPES = ['message.send', 'choice.select', 'permission.answer'] as const;

export type ServerEventType = (typeof SERVER_EVENT_TYPES)[number];
export type ClientEventType = (typeof CLIENT_EVENT_TYPES)[number];

export interface WireMessage {
  id: string;
  /** 이 메시지가 생긴 이벤트 번호. `GET /v1/messages?before=` 의 쪽 넘김 기준이다. */
  seq?: number;
  role: 'user' | 'pickle';
  kind: 'text' | 'card' | 'file' | 'choice';
  body: Record<string, unknown>;
  createdAt: string;
  /** 답장한 말(명세 18 §5). */
  replyTo?: ReplyQuote;
}

export interface WireArtifact {
  id: string;
  taskId?: string | null;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
  /** 보관함 목록에만: 「채팅에서 보기」가 여는 말의 번호. */
  messageSeq?: number;
  /** 파일 검사 결과. 없으면 검사하지 않은 파일이다(명세 21 §16.5). */
  scan?: 'clean' | 'flagged';
  /** 브라우저로 받은 파일의 출처 호스트(명세 21 §16.18). */
  source?: string;
}

export interface PatchOp {
  op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';
  path: string;
  from?: string;
  value?: unknown;
}

interface Envelope<T extends string, P> {
  id?: number;
  type: T;
  ts: string;
  payload: P;
}

export type ServerEvent =
  | Envelope<'hello', { lastEventId: number; serverTime: string; status: string | null }>
  | Envelope<'message.created', { message: WireMessage }>
  /** 이미 낸 말풍선의 글이 바뀌었다(예약 말풍선). 앱은 가진 말풍선만 바꾼다. */
  | Envelope<'message.updated', { message: WireMessage }>
  | Envelope<'message.ack', { clientId: string; messageId: string }>
  | Envelope<'status.changed', { text: string | null }>
  /** 내 말을 worker 가 집었다(delivered)·답을 만들기 시작했다(read). 번호가 없다. */
  | Envelope<'message.receipt', { messageIds: string[]; state: 'delivered' | 'read' }>
  | Envelope<'pickle.ready', Record<string, never>>
  | Envelope<'card.created', { cardId: string; messageId: string; bundleRef: string; state: Record<string, unknown> }>
  | Envelope<'card.patch', { cardId: string; ops: PatchOp[] }>
  | Envelope<'artifact.created', { artifact: WireArtifact }>
  | Envelope<'artifact.deleted', { artifactId: string }>
  | Envelope<'device.request', { requestId: string; deviceId: string; kind: string; params: Record<string, unknown> }>
  | Envelope<'autonomy.changed', { autonomy: AutonomyLevel }>
  /** `fromSeq` 부터 뒤의 기본 채팅 말풍선이 안 보인다(명세 18 §5). */
  | Envelope<'messages.rewound', { fromSeq: number }>
  /** 내 피클의 모습이 바뀌었다(명세 19 §2). */
  | Envelope<'pickle.look', { look: PickleLook }>
  /** 내 MCP 연결이 바뀌었다. 앱은 다시 조회한다(명세 19 §4). */
  | Envelope<'mcp.changed', Record<string, never>>
  /** 사용량 비율이 1% 바뀌었거나 소진·초기화(명세 21 §3). */
  | Envelope<'usage.changed', UsageResponse>
  // 앱은 받으면 다시 조회한다(명세 05 §11).
  | Envelope<'contacts.changed', Record<string, never>>
  | Envelope<'peer.changed', { errandId: string }>
  // 연결·예약·기억이 바뀌었다. 앱은 받으면 다시 조회한다(명세 06 §11).
  | Envelope<'connection.updated', { connectionId: string; linked?: 'google' | 'microsoft' | 'naver'; naverSetup?: string }>
  | Envelope<'connection.failed', { provider: string; reason: string }>
  | Envelope<'schedule.updated', { scheduleId: string }>
  | Envelope<'memory.updated', Record<string, never>>
  // 통화·연습 전화가 바뀌었다(명세 07 §13). 전화의 말은 싣지 않고 앱이 API 로 읽는다.
  | Envelope<'call.changed', { callId: string; status: CallStatus; endReason: CallEndReason | null }>
  | Envelope<'phone.changed', { phoneCallId: string; status: PhoneCallStatus }>
  | Envelope<'phone.line', { phoneCallId: string; seq: number }>
  // PC 가 붙거나 떨어졌다(명세 08 §14). 번호 없이 보내고 앱은 `GET /v1/pcs` 로 다시 읽는다.
  | Envelope<'pc.status', { pcId: string; online: boolean }>
  // FCM 없이 띄운 서버의 알림. FCM 데이터 메시지와 같은 값을 번호 없이(놓치면 다시 보내지 않는다) 보낸다.
  | Envelope<'push', { data: Record<string, string> }>
  // 보관함 키 옮기기 요청이 바뀌었다(명세 13). 번호 없이 보낸다.
  | Envelope<'transfer.changed', { requestId: string; state: 'claimed' | 'sealed' | 'cancelled' }>;

export type ClientEvent =
  | {
      type: 'message.send';
      /** `attachments` 가 있으면 `text` 는 빈 글이어도 된다. `dictated` 는 받아쓴 구간(UTF-16 위치, `end` 는 다음 자리).
       * `browser` 는 MCP 로그인을 서버 브라우저에서 지날 수 있는 앱이 싣는다(명세 23 §6). */
      payload: { clientId: string; text: string; attachments?: string[]; dictated?: Array<{ start: number; end: number }>; replyTo?: string; browser?: 'server' };
    }
  | { type: 'choice.select'; payload: { messageId: string; choiceId: string } }
  | { type: 'permission.answer'; payload: { requestId: string; optionId: string } };

export function isValidWireMessage(input: unknown): boolean {
  return validateEventSchema(input) === true;
}

export interface ChoiceOption {
  id: string;
  title: string;
  description: string;
}

/** `kind: 'choice'` 메시지의 본문. 고른 뒤에는 `selected` 가 채워진다. */
export interface ChoiceBody {
  purpose: 'autonomy';
  text: string;
  options: ChoiceOption[];
  selected?: string;
}

export const AUTONOMY_LEVELS = ['ask_always', 'ask_irreversible', 'ask_when_needed'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];
export const isAutonomyLevel = (v: unknown): v is AutonomyLevel => AUTONOMY_LEVELS.includes(v as AutonomyLevel);

/** 자율 수준 3택(명세 §2). id 가 `pickles.autonomy` 에 그대로 저장된다. */
export const AUTONOMY_OPTIONS: ReadonlyArray<ChoiceOption & { id: AutonomyLevel }> = [
  { id: 'ask_always', title: '매번 허락 받기', description: '부탁하신 일만 하고, 사이트를 바꾸거나 무언가 보내기 전에 먼저 허락을 받을게요.' },
  { id: 'ask_irreversible', title: '되돌리기 힘든 일만 허락 받기', description: '웹 조사나 문서 정리 정도는 알아서 하고, 전화나 결제는 먼저 허락을 받을게요.' },
  { id: 'ask_when_needed', title: '필요할 때만 허락 받기', description: '스스로 판단하고, 허락이 필요하다고 생각할 때만 여쭤볼게요.' },
];
