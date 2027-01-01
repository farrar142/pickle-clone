import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const ASK_PERMISSION = 'ask_permission';

/** 작업을 끝내는 모델이 「맡은 일을 하지 않았다」(거절·되묻기)를 알리는 도구. 서버는 선택지와 답의 뜻을 모른다. */
export const END_DECLINED = 'end_declined';
export const END_DECLINED_RESULT = '작업 카드에 「그만뒀어요」로 남긴다. 이어서 도구 없이 끝맺는 답을 한다.';
export const END_UNABLE_RESULT = '작업 카드에 「하지 못했어요」로 남긴다. 이어서 도구 없이 끝맺는 답을 한다.';

/** `end_declined` 가 「거절이 아니라 막혀서 못 했다」를 알리는가. */
export const saysUnable = (input: unknown): boolean => (input as { unable?: unknown } | null | undefined)?.unable === true;

/** 작업에만 준다(대화 차례에는 없다). */
export function declineToolSet(): ToolSet {
  return {
    [END_DECLINED]: tool({
      description: '맡긴 일을 하지 않은 채 끝낼 때(사용자가 허락을 거절했거나, 로그인·본인 확인에 막혔거나, 수량 같은 것을 되물으며 끝낼 때) 끝맺는 답 직전에 한 번 부른다. 화면에서 필요한 것을 찾지 못했거나 카드·비밀번호·인증번호를 넣지 못해 하지 못하고 끝내거나, 찾아 달라는 값·정보를 끝내 찾지 못했거나 맡은 조사·정리를 끝내지 못한 채 멈추면(「아직 끝나지 않았어요」라고 답할 때) unable 을 true 로 부른다. 그 밖에 일부라도 해냈거나, 주문·결제·전송이 됐는지 모르거나, 조사·문서 결과를 낸 뒤 더 필요한지 묻는 것이거나, 그 밖의 도구 실패면 부르지 않는다.',
      inputSchema: obj({ unable: { type: 'boolean', description: '거절이나 되묻기가 아니라 막혀서 하지 못했으면 true' } }, []),
    }),
  };
}

export interface PermissionInput {
  emoji: string;
  title: string;
  rows: Array<{ label: string; value: string }>;
  /** `wallet`: 서버가 더한 간편결제 선택지. 모델은 만들지 못한다. */
  options: Array<{ label: string; declines?: true; wallet?: true }>;
}

/** 이 작업에서 결제 단추를 이미 누른 뒤에 다시 묻는 것이 무엇인지. 실패해서 다시 하거나(까닭과 함께), 다른 것이다. */
export type PreviousPayment = { result: 'failed'; reason: string } | { result: 'another' };

/** 모델에 보이는 `ask_permission` 정의(둘째 조각 명세 §6). 실행은 부르는 쪽이 한다. */
export function permissionToolSet(): ToolSet {
  const str = (description: string) => ({ type: 'string', description });
  return {
    [ASK_PERMISSION]: tool({
      description: '사용자의 허락이 필요한 동작 앞에서 허락 카드를 띄우고, 답을 받을 때까지 멈춘다. 다른 도구와 함께 부르지 않는다.',
      inputSchema: obj(
        {
          emoji: str('이모지 한 개'),
          title: str('무엇을 허락받는지 한 줄(40자 이내)'),
          rows: { type: 'array', description: '동작을 설명하는 줄 1~6개', items: { type: 'object', properties: { label: str('12자 이내'), value: str('80자 이내') }, required: ['label', 'value'], additionalProperties: false } },
          options: { type: 'array', description: '버튼 2~3개. 후보 가운데 고르게 할 때는 후보마다 하나씩 6개까지. 하나는 하지 않는 쪽', items: { type: 'object', properties: { label: str('24자 이내, 서로 다르게'), declines: { type: 'boolean', description: '누르면 하지 않는 쪽이면 true' } }, required: ['label', 'declines'], additionalProperties: false } },
          previous: { type: 'string', enum: ['failed', 'another'], description: '이 작업에서 결제 단추를 이미 누른 뒤에 다시 물을 때만. 화면에 실패가 보였으면 failed, 다른 것을 한 번 더 사면 another. 됐는지 모르면 묻지 않는다.' },
          failure: str('previous 가 failed 일 때 화면이 보여 준 실패 까닭(60자 이내)'),
        },
        ['emoji', 'title', 'rows', 'options'],
      ),
    }),
  };
}

/** 글자 수는 코드 포인트로 센다(이모지·한글이 같은 한 글자). 비었거나 길거나 줄바꿈이 있으면 null. */
const line = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t && [...t].length <= max && !/[\r\n]/.test(t) ? t : null;
};
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** 이름만으로 「하지 않는 쪽」인 단추. 「취소하기」처럼 그 일 자체일 수 있는 이름은 넣지 않는다. */
const STOP_LABEL = /^(?:그만두기|그만둘래요|하지 않기|안 하기|안 할래요|not now|never ?mind|don['’]t do it|やめる|やめておく|しない|不用了|先不要|vazgeç|아니요|아니오|no|いいえ|不要|hay[ıi]r)$/i;

/** 모델이 어느 선택지에도 표시를 달지 않으면 이름으로 가린다. */
const marked = (labels: string[], declines: boolean[]): PermissionInput['options'] =>
  labels.map((label, n) => (declines[n] || (!declines.includes(true) && STOP_LABEL.test(label)) ? { label, declines: true as const } : { label }));

/** 입력 제한 검증. 어긋나면 모델에 돌려줄 오류 글. */
export function parsePermissionInput(input: unknown): { ok: true; value: PermissionInput; previous?: PreviousPayment } | { ok: false; error: string } {
  const bad = (what: string) => ({ ok: false as const, error: `ask_permission 입력이 제한을 벗어났다: ${what}. 고쳐서 다시 부른다.` });
  const i = record(input);
  const emoji = line(i.emoji, 8);
  if (!emoji) return bad('emoji 는 8자 이내 이모지 한 개');
  const title = line(i.title, 40);
  if (!title) return bad('title 은 1~40자 한 줄');
  if (!Array.isArray(i.rows) || i.rows.length < 1 || i.rows.length > 6) return bad('rows 는 1~6개');
  const rows = i.rows.map((r) => ({ label: line(record(r).label, 12), value: line(record(r).value, 80) }));
  if (rows.some((r) => !r.label || !r.value)) return bad('rows 의 label 은 1~12자, value 는 1~80자 한 줄');
  if (!Array.isArray(i.options) || i.options.length < 2 || i.options.length > 6) return bad('options 는 2~6개');
  const labels = i.options.map((o) => line(record(o).label, 24));
  if (labels.some((l) => !l)) return bad('options 의 label 은 1~24자 한 줄');
  if (new Set(labels).size !== labels.length) return bad('options 의 label 은 서로 달라야 한다');
  const reason = line(i.failure, 60);
  if (i.previous === 'failed' && !reason) return bad('previous 가 failed 면 failure 에 실패 까닭을 60자 이내 한 줄로');
  const previous: PreviousPayment | undefined = i.previous === 'failed' ? { result: 'failed', reason: reason! } : i.previous === 'another' ? { result: 'another' } : undefined;
  return { ok: true, ...(previous ? { previous } : {}), value: { emoji, title, rows: rows as PermissionInput['rows'], options: marked(labels as string[], i.options.map((o) => record(o).declines === true)) } };
}

const NOT_DONE = '이 동작은 하지 않고 지금까지의 결과로 마무리한 뒤 사용자에게 알린다.';
export const permissionTaskLimitText = (max: number): string => `허락 요청은 한 작업에 ${max}번까지다. ${NOT_DONE}`;
export const permissionWaitingLimitText = (max: number): string => `답을 기다리는 허락이 이미 ${max}개다. ${NOT_DONE} 먼저 대기 중인 허락에 답해 달라고 전한다.`;
export const PERMISSION_ALONE_TEXT = 'ask_permission 은 혼자 부른다. 이번 응답의 호출은 모두 실행하지 않았다.';
export const permissionAnswerText = (label: string): string => `사용자가 「${label}」 버튼을 눌렀다.`;
/** 선택지와 뜻이 같지 않은 채팅 답(조건·바꾸는 말)에 덧붙인다. */
export const FREE_ANSWER_GUIDE =
  '카드에 적힌 그대로의 허락이 아니다. 내용을 바꾸는 말이면 이전 내용으로는 실행하지 않고, 바꾼 내용으로 ask_permission 을 다시 불러 새로 허락을 받은 뒤에 한다. 조건은 지킨다. 하지 않고 끝내거나 되묻고 끝내면 end_declined 를 부른다.';

/** 확정된 답을 모델에 주는 도구 결과 글. 채팅 답이 어느 선택지와 뜻이 같으면 그 문구를 덧붙인다. */
export const permissionResultText = (answeredBy: string | null, answer: string, optionLabel?: string, card?: AnsweredCard): string =>
  (answeredBy !== 'chat' ? permissionAnswerText(answer) : `사용자가 채팅으로 답했다: 「${answer}」${optionLabel ? ` (「${optionLabel}」에 해당)` : `\n${FREE_ANSWER_GUIDE}`}`) + (card ? `\n${answeredCardText(card)}` : '');

export interface AnsweredCard {
  title: string;
  rows: ReadonlyArray<{ label: string; value: string }>;
}

/** 어느 카드에 한 답인지. 열린 카드가 여럿이면 단추 이름만으로는 갈리지 않는다(#339). */
const answeredCardText = (card: AnsweredCard): string =>
  `답한 카드: 「${card.title}」(${card.rows.map((r) => `${r.label}: ${r.value}`).join(' · ')}). 이 답은 이 카드에만 해당한다. 앞선 부탁이나 다른 열린 카드와 내용이 다르면 이 카드에 적힌 것을 따른다.`;
