// 피클끼리 대화의 바꿔 끼우는 자리(명세 05 §13·§16). 구현은 각 덩어리가 한다.
import type { Redis } from 'ioredis';
import type { Db, DbExecutor } from '@pickle/db';
import type { PeerRow } from '@pickle/protocol';
import type { PeerActionKind, PeerSide } from './rules.js';

/** 말하는 쪽이 이번 차례에 낸 것. */
export type SpeakerAction =
  | { kind: 'reply'; text: string; close?: boolean }
  | { kind: 'ask_owner'; question: string }
  /** `startsAt` 은 한국 시간 `YYYY-MM-DDTHH:mm`. */
  | { kind: 'propose'; startsAt: string; place?: string; memo?: string }
  | { kind: 'request_owner_action'; rows: PeerRow[] }
  /** 모델·검사 호출이 실패했거나 보낼 말을 만들지 못했다. */
  | { kind: 'failed' };

/** 차례를 시작할 때의 값. 쓸 때 이것과 같아야 한다. */
export interface TurnToken {
  errandId: string;
  /** 말할 피클의 주인. */
  userId: string;
  peerId: string;
  side: PeerSide;
  n: number;
  shareVersion: number;
  peerShareVersion: number;
  allowed: PeerActionKind[];
}

export interface Speaker {
  speak(turn: TurnToken, now: Date): Promise<SpeakerAction>;
}

export interface FoundContact {
  userId: string;
  pickleName: string;
  ownerName: string;
}

export interface ContactFinder {
  /** `key` 는 지금 피클 ID 다. */
  find(key: string): Promise<FoundContact | null>;
}

export interface PeerTransport {
  /** 차례인 쪽의 일을 넣는다. `step` 은 넣을 때마다 오른다. */
  deliver(errandId: string, step: number): Promise<void>;
}

export type GuardVerdict = { ok: true; text: string } | { ok: false; reason: 'never' | 'note' | 'commit' };

export interface OutboundGuard {
  /** `owner` 는 내 주인의 부탁·답이다. 수락·약속이 여기 있는 것인지 본다. 상대의 말은 넣지 않는다. */
  check(input: { userId: string; text: string; never: string[]; note: string; owner: string[] }): Promise<GuardVerdict>;
}

/** 용건에 일어난 일. 커밋 뒤에 카드·알림을 맞추는 쪽이 받는다. */
export interface PeerChange {
  errandId: string;
  /** 화면을 다시 맞출 사람들. 여기 없는 사람에게는 아무것도 내지 않는다. */
  userIds: string[];
  kind: 'opened' | 'message' | 'question' | 'proposal' | 'resumed' | 'started' | 'held' | 'closed' | 'appointment_cancelled';
}

/** 용건 서비스의 트랜잭션 하나. */
export interface PeerWork {
  tx: DbExecutor;
  now: Date;
  deps: PeerDeps;
  /** 커밋 뒤에 할 일을 넣는다. */
  after(fn: () => Promise<unknown>): void;
  /** 용건이 바뀌었음을 적는다. `peer.changed` 이벤트와 [PeerDeps.changed] 가 커밋 뒤에 나간다. */
  changed(change: PeerChange): void;
}

/** 부탁 작업(명세 05 §8). */
export interface PeerTasks {
  /** 승인한 트랜잭션 안에서 작업을 만든다. 큐에 넣는 것은 `w.after` 로 한다. */
  create(w: PeerWork, input: { proposalId: string }): Promise<void>;
  /** `userId` 의 작업 가운데 `peerId` 의 부탁을 그만둔다. */
  cancel(w: PeerWork, input: { userId: string; peerId: string }): Promise<void>;
}

/** 부탁 작업이 아직 이어지지 않은 자리. 이때 말하는 쪽에는 `request_owner_action` 을 주지 않는다. */
export const NO_PEER_TASKS: PeerTasks = { create: async () => {}, cancel: async () => {} };

export interface PeerDeps {
  db: Db;
  redis: Redis;
  now: () => Date;
  transport: PeerTransport;
  tasks: PeerTasks;
  /** 카드·푸시를 맞춘다. 커밋 뒤에 부른다. */
  changed?: (change: PeerChange) => Promise<void>;
}
