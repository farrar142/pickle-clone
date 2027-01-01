import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { canonicalJson } from './canonical.js';
import { isPcLevel, lowestLevel, type PcLevel, type PcTab } from './judgment.js';
import type { PcToolName } from './tools.js';

/*
 * 열쇠는 SPKI DER, 서명은 base64url(여백 없음). 폰: ECDSA P-256 + SHA-256, 서명은 DER(Android `SHA256withECDSA` 그대로).
 * PC: Ed25519. 서명하는 글은 `pickle.pc.v1.<종류>\n` + `canonicalJson([...])` 의 UTF-8 이다.
 */

export const CAP_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const APPROVAL_TTL_MS = 10 * 60 * 1000;
export const PAIR_TTL_MS = 10 * 60 * 1000;
/** 앱의 시계가 앞선 것을 받아 주는 폭. */
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

const message = (kind: string, fields: unknown[]): string => `pickle.pc.v1.${kind}\n${canonicalJson(fields)}`;
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('base64url');

/** 입력 전체의 해시. 앱도 PC 도 받은 입력에서 스스로 계산한다. */
export const inputHash = (input: unknown): string => sha256(canonicalJson(input));

export interface ApprovalStatement {
  pcId: string;
  taskId: string;
  seq: number;
  tool: PcToolName;
  inputHash: string;
  /** PC 가 물음에 적어 준 작업 폴더. */
  folder: string;
  /** PC 가 준 난수와 그 만료(epoch ms, PC 의 시계). 앱은 고치지 않고 서명한다. */
  nonce: string;
  expiresAt: number;
  /** 있으면 「실행」이 이 일의 바깥 글을 이 번호까지 푼다(명세 08 §10). */
  outside?: number;
  /** 내 탭 카드에 보인 대상. 서명에 담는다(§8 「내 탭의 허락」). */
  targets?: PcTab[];
  /** 비밀 값을 넣는 명령. 그 경고를 보이지 않는 옛 앱의 서명은 맞지 않는다. */
  secrets?: boolean;
}

export const approvalMessage = (s: ApprovalStatement): string => {
  const fields = [s.pcId, s.taskId, s.seq, s.tool, s.inputHash, s.folder, s.nonce, s.expiresAt];
  if (s.secrets) return message('approve-secrets', [...fields, s.outside ?? null]);
  if (s.targets) return message('approve-tabs', [...fields, s.targets.map((t) => [t.tab, t.title, t.url]), s.outside ?? null]);
  return s.outside === undefined ? message('approve', fields) : message('approve-release', [...fields, s.outside]);
};

/** 상한: 폰이 서명해 PC 에 준 자율 수준. */
export interface Cap {
  pcId: string;
  userId: string;
  level: PcLevel;
  /** 커지는 것만 받는다. */
  serial: number;
  /** epoch ms. 30일이 지나면 「매번」으로 돌아간다. */
  issuedAt: number;
}

export interface SignedCap {
  cap: Cap;
  signature: string;
}

export const capMessage = (c: Cap): string => message('cap', [c.pcId, c.userId, c.level, c.serial, c.issuedAt]);

export function isSignedCap(v: unknown): v is SignedCap {
  const s = v as Partial<SignedCap> | null;
  const c = s?.cap as Partial<Cap> | undefined;
  return typeof s?.signature === 'string' && !!c && typeof c.pcId === 'string' && typeof c.userId === 'string' && isPcLevel(c.level) && Number.isSafeInteger(c.serial) && c.serial! >= 0 && Number.isSafeInteger(c.issuedAt);
}

export const connectMessage = (pcId: string, nonce: string): string => message('connect', [pcId, nonce]);
export const pairMessage = (codeHash: string, pcPublicKey: string): string => message('pair', [codeHash, pcPublicKey]);
export const pairPollMessage = (pcId: string, timestamp: number): string => message('poll', [pcId, timestamp]);
export const pairPcMacMessage = (pcPublicKey: string): string => message('pair-pc', [pcPublicKey]);

export interface PhoneClaim {
  pcId: string;
  pcPublicKey: string;
  phonePublicKey: string;
  userId: string;
  /** 확장 팝업에 보이는 연결된 계정 이름. */
  displayName: string;
}

export const pairPhoneMacMessage = (c: PhoneClaim): string => message('pair-phone', [c.pcId, c.pcPublicKey, c.phonePublicKey, c.userId, c.displayName]);

/** 등록 코드의 글자: 32개라 16자가 80비트다(0·1·I·O 없음). */
export const PAIR_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIR_CODE_LENGTH = 16;

export const newPairCode = (): string => Array.from(randomBytes(PAIR_CODE_LENGTH), (b) => PAIR_CODE_ALPHABET[b % 32]).join('');
/** 사람이 넣은 코드: 대문자로, 빈칸·`-` 는 뺀다. 꼴이 아니면 null. */
export function normalizePairCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  return code.length === PAIR_CODE_LENGTH && [...code].every((c) => PAIR_CODE_ALPHABET.includes(c)) ? code : null;
}

/** 서버에는 코드 대신 이것만 보낸다. `code` 는 `normalizePairCode` 를 지난 값. */
export const pairCodeHash = (code: string): string => sha256(`pickle.pc.v1.code\n${code}`);
export const pairMac = (code: string, text: string): string => createHmac('sha256', code).update(text, 'utf8').digest('base64url');

export function sameMac(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const publicKeyText = (key: KeyObject): string => key.export({ format: 'der', type: 'spki' }).toString('base64url');

export function parsePublicKey(text: string, type: 'ed25519' | 'ec'): KeyObject | null {
  try {
    const key = createPublicKey({ key: Buffer.from(text, 'base64url'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== type) return null;
    if (type === 'ec' && key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return key;
  } catch {
    return null;
  }
}

export const parsePrivateKey = (pkcs8: string): KeyObject => createPrivateKey({ key: Buffer.from(pkcs8, 'base64url'), format: 'der', type: 'pkcs8' });

/** PC 열쇠(Ed25519)의 서명. */
export const signByPc = (key: KeyObject, text: string): string => sign(null, Buffer.from(text, 'utf8'), key).toString('base64url');
export function verifyByPc(publicKey: string, text: string, signature: string): boolean {
  const key = parsePublicKey(publicKey, 'ed25519');
  return !!key && verify(null, Buffer.from(text, 'utf8'), key, Buffer.from(signature, 'base64url'));
}

/** 폰 열쇠(P-256)의 서명. 실제 폰은 Keystore 가 하고, 이것은 시험·`FakePc` 용이다. */
export const signByPhone = (key: KeyObject, text: string): string => sign('sha256', Buffer.from(text, 'utf8'), key).toString('base64url');
export function verifyByPhone(publicKey: string, text: string, signature: string): boolean {
  const key = parsePublicKey(publicKey, 'ec');
  return !!key && verify('sha256', Buffer.from(text, 'utf8'), key, Buffer.from(signature, 'base64url'));
}

export interface LevelInputs {
  /** 폰이 서명한 상한. PC 는 서명·`pcId`·`serial` 을 확인해 받은 것만 넣는다. 없으면 「매번」. */
  cap: Cap | null;
  /** 확장 팝업에서 낮춘 값. PC 에서만 푼다. */
  fixed: PcLevel | null;
  /** 서버가 말한 수준. */
  server: PcLevel;
  now: number;
}

/** PC 가 쓰는 수준 = 폰 상한·PC 고정 상한·서버가 말한 수준 가운데 가장 낮은 것. */
export function effectiveLevel({ cap, fixed, server, now }: LevelInputs): PcLevel {
  const live = cap && now < cap.issuedAt + CAP_TTL_MS && cap.issuedAt <= now + CLOCK_SKEW_MS;
  return lowestLevel(live ? cap.level : 'ask_always', fixed ?? 'ask_when_needed', server);
}
