import { FILE_NAME_CHARS } from '@pickle/protocol/names';

/** 작업 폴더 밖으로 나가거나 허용 밖 이름을 쓰는 경로. 모델에게 돌려줄 수 있는 한국어 이유가 들어 있다. */
export class PathRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathRejected';
  }
}

export const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const NAME_SEGMENT_PATTERN = new RegExp(`^[${FILE_NAME_CHARS}]+$`, 'u');
export const MAX_SEGMENT_LENGTH = 100;
export const MAX_PATH_LENGTH = 200;

export const WORKSPACE_ROOT = '/workspace';

/** 컨테이너 안 작업 폴더. */
export function taskDir(taskId: string): string {
  if (!TASK_ID_PATTERN.test(taskId)) throw new PathRejected(`작업 번호가 올바르지 않다: ${taskId}`);
  return `${WORKSPACE_ROOT}/tasks/${taskId}`;
}

export interface TaskPath {
  /** 작업 폴더 기준 상대 경로(`a/b.md`). */
  rel: string;
  /** 컨테이너 안 절대 경로. */
  abs: string;
  /** 마지막 토막(파일명). */
  fileName: string;
}

/**
 * `file_write` 의 `path` 를 `/workspace/tasks/{taskId}/` 아래 경로로 정규화한다. 문자열만 보는 검사다 —
 * 심볼릭 링크 탈출은 컨테이너에서 실제 경로를 풀어 따로 거른다(`writeTaskFile`).
 * 거부: 빈 값·절대 경로·`..`·`.`·빈 토막(`a//b`)·역슬래시·허용 밖 글자·너무 긴 이름.
 */
export function normalizeTaskPath(taskId: string, input: unknown): TaskPath {
  const dir = taskDir(taskId);
  if (typeof input !== 'string' || input.length === 0) throw new PathRejected('path 가 비어 있다');
  if (input.length > MAX_PATH_LENGTH) throw new PathRejected(`path 가 너무 길다(최대 ${MAX_PATH_LENGTH}자)`);
  if (input.startsWith('/')) throw new PathRejected('절대 경로는 쓸 수 없다 — 작업 폴더 기준 상대 경로(예: report.md)로 쓴다');
  if (input.includes('\\')) throw new PathRejected('역슬래시는 쓸 수 없다 — 폴더 구분은 / 로 한다');
  const segments = input.split('/');
  for (const s of segments) {
    if (s === '') throw new PathRejected('빈 폴더 이름이 있다(//)');
    if (s === '.' || s === '..') throw new PathRejected('상위 경로(..)나 현재 경로(.)는 쓸 수 없다');
    if (s.length > MAX_SEGMENT_LENGTH) throw new PathRejected(`이름이 너무 길다(최대 ${MAX_SEGMENT_LENGTH}자): ${s.slice(0, 20)}…`);
    if (!NAME_SEGMENT_PATTERN.test(s)) throw new PathRejected(`허용하지 않는 글자가 있다: ${s} — 한글·영문·일본어(가나·한자)·숫자·-_. 만 쓸 수 있다`);
  }
  return { rel: segments.join('/'), abs: `${dir}/${segments.join('/')}`, fileName: segments.at(-1)! };
}
