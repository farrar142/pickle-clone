import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical.js';
import type { AskReason } from './judgment.js';

/*
 * 화면 조작(명세 10)의 값: 프로그램 신원, 폰 카드에 보이고 서명에 담는 것, 프로그램 목록.
 * 카드는 서명하는 값으로만 그린다. 여기에 칸을 더하면 서명 글에도 더한다.
 */

/** 모델의 `effect`. `none` 이 아니면 PC 는 묻는다. */
export const SCREEN_EFFECTS = ['none', 'send', 'pay', 'delete'] as const;
export type ScreenEffect = (typeof SCREEN_EFFECTS)[number];

/** `screen_key` 가 받는 키는 이것뿐이다. */
export const SCREEN_KEYS = ['Enter', 'Ctrl+Enter', 'Alt+S', 'Tab', 'Shift+Tab', 'Escape', 'Up', 'Down', 'Left', 'Right', 'PageUp', 'PageDown', 'Home', 'End', 'Backspace', 'Delete', 'Ctrl+F', 'Ctrl+S'] as const;
export type ScreenKey = (typeof SCREEN_KEYS)[number];

export const SCREEN_TYPE_MODES = ['insert', 'replace'] as const;
export type ScreenTypeMode = (typeof SCREEN_TYPE_MODES)[number];

export const SCREEN_LIMITS = { typeChars: 2000, scroll: 20, elements: 400, textChars: 20_000 } as const;

/** 프로그램 신원(명세 10 §4). 창 제목과 화면의 이름은 넣지 않는다. */
export type AppIdentity =
  | { kind: 'package'; family: string }
  | { kind: 'signed'; signer: string; path: string }
  | { kind: 'file'; path: string; sha256: string };

const identityFields = (app: AppIdentity): string[] =>
  app.kind === 'package' ? [app.kind, app.family] : app.kind === 'signed' ? [app.kind, app.signer, app.path] : [app.kind, app.path, app.sha256];

/** 목록과 거두기가 프로그램을 가리키는 값. */
export const appId = (app: AppIdentity): string => createHash('sha256').update(canonicalJson(identityFields(app)), 'utf8').digest('base64url');

/** 프로그램 허락 카드. */
export interface AppGrantCard {
  kind: 'app-grant';
  app: AppIdentity;
  /** 파일이 스스로 적은 이름. */
  name: string;
  /** 게시자. 서명이 없으면 빈 글. */
  publisher: string;
  /** 실행 파일 자리. 꾸러미 앱은 빈 글. */
  location: string;
}

/** 보내기·결제·지우기 직전 카드. */
export interface ScreenActCard {
  kind: 'screen-act';
  appId: string;
  program: string;
  windowTitle: string;
  /** 누를 자리의 이름. 모르면 빈 글. */
  target: string;
  /** 그 창의 글 칸에 지금 든 값 전부. */
  fields: Array<{ name: string; value: string }>;
  selected: string[];
  /** 이번에 적을 글. */
  typed: string;
  /** 누를 곳을 표시한 창 그림. 그림 자체는 `GET /v1/pc/previews/{id}` 로 받고 `sha256`(base64url)을 견준다. `rect` 는 [x, y, 너비, 높이]. */
  preview?: { id: string; sha256: string; rect: [number, number, number, number] };
}

export type ScreenCard = AppGrantCard | ScreenActCard;

export interface AppGrantStatement {
  pcId: string;
  card: AppGrantCard;
  nonce: string;
  expiresAt: number;
}

export interface ScreenActStatement {
  pcId: string;
  taskId: string;
  seq: number;
  tool: string;
  inputHash: string;
  reasons: AskReason[];
  card: ScreenActCard;
  nonce: string;
  expiresAt: number;
}

const message = (kind: string, fields: unknown[]): string => `pickle.pc.v1.${kind}\n${canonicalJson(fields)}`;

export const appGrantMessage = ({ pcId, card, nonce, expiresAt }: AppGrantStatement): string =>
  message('app-grant', [pcId, identityFields(card.app), card.name, card.publisher, card.location, nonce, expiresAt]);

/** 그림의 `id` 는 담지 않는다: 보인 그림은 해시가 정한다. */
export const screenActMessage = ({ pcId, taskId, seq, tool, inputHash, reasons, card, nonce, expiresAt }: ScreenActStatement): string =>
  message('screen-act', [
    pcId, taskId, seq, tool, inputHash, reasons, card.appId, card.program, card.windowTitle, card.target,
    card.fields.map((f) => [f.name, f.value]), card.selected, card.typed,
    card.preview ? [card.preview.sha256, ...card.preview.rect] : null,
    nonce, expiresAt,
  ]);

/** 거두기의 답은 PC 가 서명한다. `nonce` 는 앱이 만든 것. */
export const appRevokeMessage = (pcId: string, id: string, nonce: string): string => message('app-revoke', [pcId, id, nonce]);

/** 다루는 프로그램 하나. */
export interface PcAppView {
  appId: string;
  name: string;
  publisher: string;
  location: string;
}

/** 답이 온 뒤에 남길 카드: 창의 글을 지운다(명세 10 §9). 프로그램의 신원과 이름은 둔다. */
export const maskScreenCard = (card: ScreenCard): ScreenCard =>
  card.kind === 'app-grant' ? card : { kind: card.kind, appId: card.appId, program: card.program, windowTitle: '', target: '', fields: [], selected: [], typed: '' };

/** 기록에 남길 입력: 적은 글은 글자 수만. */
export const maskScreenInput = <T extends Record<string, unknown>>(tool: string, input: T): T =>
  tool === 'screen_type' && typeof input.text === 'string' && !/^\(\d+자\)$/.test(input.text) ? { ...input, text: `(${[...input.text].length}자)` } : input;

const isText = (v: unknown): v is string => typeof v === 'string' && v.isWellFormed();
const isTexts = (v: unknown): boolean => Array.isArray(v) && v.every(isText);

function isIdentity(v: unknown): v is AppIdentity {
  const a = v as Partial<Record<'kind' | 'family' | 'signer' | 'path' | 'sha256', unknown>> | null;
  if (a?.kind === 'package') return isText(a.family);
  if (a?.kind === 'signed') return isText(a.signer) && isText(a.path);
  return a?.kind === 'file' && isText(a.path) && isText(a.sha256);
}

/** PC 가 보낸 카드의 꼴인가(서버가 PC 를 그대로 믿지 않는다). */
export function isScreenCard(v: unknown): v is ScreenCard {
  const c = v as Partial<Record<keyof AppGrantCard | keyof ScreenActCard, unknown>> | null;
  if (c?.kind === 'app-grant') return isIdentity(c.app) && isText(c.name) && isText(c.publisher) && isText(c.location);
  if (c?.kind !== 'screen-act') return false;
  const preview = c.preview as ScreenActCard['preview'] | undefined;
  return (
    isText(c.appId) && isText(c.program) && isText(c.windowTitle) && isText(c.target) && isText(c.typed) && isTexts(c.selected) &&
    Array.isArray(c.fields) && c.fields.every((f: { name?: unknown; value?: unknown } | null) => isText(f?.name) && isText(f.value)) &&
    (preview === undefined || (isText(preview.id) && isText(preview.sha256) && Array.isArray(preview.rect) && preview.rect.length === 4 && preview.rect.every((n) => Number.isSafeInteger(n))))
  );
}
