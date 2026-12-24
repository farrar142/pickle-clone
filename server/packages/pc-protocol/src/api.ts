import type { AskReason, PcTab } from './judgment.js';
import type { PcAppView, ScreenCard } from './screen.js';
import type { Cap, SignedCap } from './signing.js';
import type { PcInput, PcToolName } from './tools.js';

/** 한 사용자의 PC 수와 이름 길이(명세 08 §5). */
export const MAX_PCS = 5;
export const MAX_PC_NAME = 20;

/** `POST /v1/pc/pair`. `signature` 는 PC 열쇠의 `pairMessage` 서명. */
export interface PairStartRequest {
  codeHash: string;
  pcPublicKey: string;
  /** `pairMac(code, pairPcMacMessage(pcPublicKey))`. */
  pcMac: string;
  signature: string;
  version: string;
}

export interface PairStartResponse {
  pcId: string;
  /** epoch ms. */
  expiresAt: number;
}

/** `GET /v1/pc/pair/{pcId}` 의 머리글 `x-pc-timestamp`(epoch ms)·`x-pc-signature`(`pairPollMessage`). */
export type PairPollResponse =
  | { status: 'pending' }
  | {
      status: 'approved';
      name: string;
      userId: string;
      displayName: string;
      phonePublicKey: string;
      /** `pairMac(code, pairPhoneMacMessage(...))`. */
      phoneMac: string;
      cap: SignedCap;
    };

/** `POST /v1/pcs/pair/lookup`. */
export interface PairLookupRequest {
  codeHash: string;
}

export interface PairLookupResponse {
  pcId: string;
  pcPublicKey: string;
  pcMac: string;
  /** `PhoneClaim`·`Cap` 에 넣을 내 id. */
  userId: string;
}

/** `POST /v1/pcs/pair/confirm`. */
export interface PairConfirmRequest {
  pcId: string;
  codeHash: string;
  name: string;
  displayName: string;
  phonePublicKey: string;
  phoneMac: string;
  cap: SignedCap;
}

export interface PcView {
  id: string;
  name: string;
  pcPublicKey: string;
  online: boolean;
  lastSeenAt: string | null;
  version: string;
  /** 「PC 프로그램을 새로 받아 주세요」. */
  outdated: boolean;
  /** 서버가 가진 마지막 상한(서명은 싣지 않는다). */
  cap: Pick<Cap, 'level' | 'serial' | 'issuedAt'> | null;
}

/** `GET /v1/pcs`. 기능이 꺼진 사용자에게는 404 `not_found` 다(앱은 메뉴를 숨긴다). */
export interface PcListResponse {
  items: PcView[];
}

/** `PATCH /v1/pcs/{id}`. 하나 이상. */
export interface PcPatchRequest {
  name?: string;
  cap?: SignedCap;
}

/**
 * PC 명령 카드(앱 고정 화면)에 서버가 주는 값. 앱은 `input` 에서 `inputHash` 를 스스로 계산해 `approvalMessage` 를 서명하고,
 * `PcApproval` 로 답한다. PC 이름은 서버 글이 아니라 앱이 등록 때 저장한 것에서 그린다.
 */
export interface PcApprovalRequest {
  pcId: string;
  taskId: string;
  seq: number;
  tool: PcToolName;
  input: PcInput;
  folder: string;
  reasons: AskReason[];
  targets?: PcTab[];
  nonce: string;
  expiresAt: number;
  /** 화면 도구의 카드(명세 10). 있으면 앱은 이것으로 카드를 그리고 `appGrantMessage`·`screenActMessage` 를 서명한다. */
  screen?: ScreenCard;
}

/** `POST /v1/pc/approvals/{requestId}`: 명령 카드의 「실행」. */
export interface PcApproveRequest {
  nonce: string;
  signature: string;
}

/** `GET /v1/pcs/{id}/commands`: 최근 것부터. `detail` 은 가린 명령·경로·주소. */
export interface PcCommandListResponse {
  items: Array<{ taskId: string | null; seq: number; tool: string; detail: string; outcome: 'ran' | 'approved' | 'rejected' | 'blocked' | 'failed'; end?: 'stopped' | 'unknown'; statusText?: string; exitCode: number | null; createdAt: string }>;
}

/** `GET /v1/pcs/{id}/apps`. PC 가 꺼져 있으면 `online` 이 false 이고 목록은 비어 있다. */
export interface PcAppListResponse {
  online: boolean;
  items: PcAppView[];
}

/** `DELETE /v1/pcs/{id}/apps/{appId}`. */
export interface PcAppRevokeRequest {
  nonce: string;
}

/** `revoked` 는 PC 가 서명해 답했다(앱이 `appRevokeMessage` 로 확인한다). `pending` 은 PC 가 다음에 켜지면 끈다. */
export type PcAppRevokeResponse = { status: 'revoked'; signature: string } | { status: 'pending' };
