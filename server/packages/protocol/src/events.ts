import { validateEventSchema } from './schemas.js';

export const SERVER_EVENT_TYPES = [
  'hello', 'message.created', 'message.ack', 'status.changed', 'pickle.ready', 'card.created', 'card.patch', 'artifact.created',
] as const;
export const CLIENT_EVENT_TYPES = ['message.send', 'choice.select'] as const;

export type ServerEventType = (typeof SERVER_EVENT_TYPES)[number];
export type ClientEventType = (typeof CLIENT_EVENT_TYPES)[number];

export interface WireMessage {
  id: string;
  role: 'user' | 'pickle';
  kind: 'text' | 'card' | 'file' | 'choice';
  body: Record<string, unknown>;
  createdAt: string;
}

export interface WireArtifact {
  id: string;
  taskId?: string | null;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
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
  | Envelope<'message.ack', { clientId: string; messageId: string }>
  | Envelope<'status.changed', { text: string | null }>
  | Envelope<'pickle.ready', Record<string, never>>
  | Envelope<'card.created', { cardId: string; messageId: string; bundleRef: string; state: Record<string, unknown> }>
  | Envelope<'card.patch', { cardId: string; ops: PatchOp[] }>
  | Envelope<'artifact.created', { artifact: WireArtifact }>;

export type ClientEvent =
  | { type: 'message.send'; payload: { clientId: string; text: string } }
  | { type: 'choice.select'; payload: { messageId: string; choiceId: string } };

export function isValidWireMessage(input: unknown): boolean {
  return validateEventSchema(input) === true;
}
