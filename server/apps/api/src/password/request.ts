// 자체 로그인 라우트(`routes`·`accountRoutes`)가 함께 쓰는 요청 읽기와 오류.
import type { FastifyRequest } from 'fastify';
import { ApiError } from '../http.js';
import { isMailAddress } from '../mail/sender.js';
import { deviceOf, type DeviceInfo } from '../routes/session.js';

export const PASSWORD_PROVIDER = 'password';
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const invalidRequest = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
export const codeInvalid = () => new ApiError(400, 'code_invalid', '코드를 확인해 주세요.');
export const mailUnavailable = () => new ApiError(503, 'mail_unavailable', '지금은 메일을 보낼 수 없어요. 잠시 뒤에 다시 하거나 서버 관리자에게 알려 주세요.');

export type Body = Record<string, unknown>;
export const bodyOf = (req: FastifyRequest): Body => (req.body ?? {}) as Body;

export function text(body: Body, key: string, max: number): string {
  const v = body[key];
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw invalidRequest();
  return v;
}

/** 주소는 ASCII 하나만. 앞뒤 빈칸을 빼고 소문자로 맞춘다. */
export function emailOf(body: Body): string {
  const email = text(body, 'email', 300).trim().toLowerCase();
  if (!isMailAddress(email)) throw new ApiError(400, 'email_invalid', '이메일 주소를 확인해 주세요.');
  return email;
}

export function deviceIn(body: Body): DeviceInfo {
  const device = deviceOf(body.device);
  if (!device) throw invalidRequest();
  return device;
}

export function flowIdOf(raw: string): string {
  if (!UUID_RE.test(raw)) throw codeInvalid();
  return raw;
}

export function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return (err.cause?.code ?? err.code) === '23505';
}
