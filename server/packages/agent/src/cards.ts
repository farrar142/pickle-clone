/** 채팅 말로 카드·작업을 움직이는 도구(명세 §6). 무엇을 할지는 대화 모델이 대화를 보고 고른다. */
import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export interface OpenPermission {
  requestId: string;
  title: string;
  options: Array<{ id: string; label: string; declines?: boolean; wallet?: boolean }>;
  /** 카드의 「라벨 / 값」 줄. */
  rows?: Array<{ label: string; value: string }>;
  /** 허락이 아니라 로그인 방법을 고르는 카드. */
  choice?: boolean;
  /** 「허락」은 카드의 단추로만 받는다. 채팅 말로는 그만두는 것만 된다. */
  buttonOnly?: boolean;
}

/** 허락 카드가 열려 있지 않은 도는 작업. */
export interface RunningTask {
  taskId: string;
  title: string;
  /** 부탁한 말. */
  asked: string;
  step: string | null;
}

export const APPROVE_CARD = 'approve_card';
export const CHANGE_WORK = 'change_work';
export const CANCEL_WORK = 'cancel_work';

export const isCardToolName = (name: string): boolean => name === APPROVE_CARD || name === CHANGE_WORK || name === CANCEL_WORK;

export function cardToolSet(): ToolSet {
  const quote = { type: 'string', description: '사용자의 이번 말에서 그대로 옮긴 부분' };
  const other = { type: 'boolean', description: '이번 말에 이 처리 말고 답해야 할 다른 부탁·질문이 함께 있으면 true' };
  return {
    [APPROVE_CARD]: tool({
      description: '허락 카드에 적힌 내용 그대로 하라는 말일 때 그 카드를 승인한다.',
      inputSchema: obj(
        { card: { type: 'string', description: '카드의 id' }, option_id: { type: 'string', description: '고른 선택지의 id(o1 등). 하는 쪽 선택지가 하나면 비워도 된다. 여럿이면 사용자의 말이 그 가운데 하나를 분명히 가리킬 때만 부른다' }, quote, other_request: other },
        ['card', 'quote'],
      ),
    }),
    [CHANGE_WORK]: tool({
      description: '카드나 도는 작업의 내용(수량·상품·받는 사람·시각)을 바꾸거나 다른 것으로 대신하거나 조건을 달 때. 카드는 닫히고 바뀐 내용으로 다시 허락을 받는다.',
      inputSchema: obj(
        { id: { type: 'string', description: '카드나 작업의 id' }, instruction: { type: 'string', description: '바꾼 뒤에 할 일. 이 글만 읽어도 무엇을 몇 개 어떻게 할지 알 수 있게 쓴다' }, quote, other_request: other },
        ['id', 'instruction', 'quote'],
      ),
    }),
    [CANCEL_WORK]: tool({
      description: '카드나 도는 작업을 그만두라는 말, 하지 말라는 답일 때. 열린 로그인 카드를 두고 비밀번호를 모른다·잊었다고 할 때도 이것이다.',
      inputSchema: obj(
        {
          ids: { type: 'array', items: { type: 'string' }, description: '그만둘 카드·작업의 id' },
          all: { type: 'boolean', description: '전부 그만두면 true' },
          password_unknown: { type: 'boolean', description: '로그인 카드를 두고 비밀번호를 모른다·잊었다고 해서 닫으면 true' },
          username_unknown: { type: 'boolean', description: '로그인 카드를 두고 아이디를 모른다·생각 안 난다고 해서 닫으면 true' },
          quote,
          other_request: other,
        },
        ['quote'],
      ),
    }),
  };
}

export type CardCall = { quote: string; otherRequest: boolean } & (
  | { name: typeof APPROVE_CARD; card: string; optionId: string | null }
  | { name: typeof CHANGE_WORK; id: string; instruction: string }
  | { name: typeof CANCEL_WORK; ids: string[]; all: boolean; passwordUnknown?: boolean; usernameUnknown?: boolean }
);

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export function parseCardCall(name: string, input: unknown): { ok: true; value: CardCall } | { ok: false; error: string } {
  const i = (input ?? {}) as Record<string, unknown>;
  const base = { quote: text(i.quote), otherRequest: i.other_request === true };
  const bad = { ok: false as const, error: `${name} 입력이 제한을 벗어났다. 고쳐서 다시 부른다.` };
  if (!base.quote) return bad;
  if (name === APPROVE_CARD && text(i.card)) return { ok: true, value: { ...base, name, card: text(i.card), optionId: text(i.option_id) || null } };
  if (name === CHANGE_WORK && text(i.id) && text(i.instruction)) return { ok: true, value: { ...base, name, id: text(i.id), instruction: text(i.instruction) } };
  if (name === CANCEL_WORK) {
    const ids = Array.isArray(i.ids) ? [...new Set(i.ids.map(text).filter(Boolean))] : [];
    if (i.all === true || ids.length > 0) return { ok: true, value: { ...base, name, ids, all: i.all === true, ...(i.password_unknown === true ? { passwordUnknown: true } : {}), ...(i.username_unknown === true ? { usernameUnknown: true } : {}) } };
  }
  return bad;
}

/** 시스템 프롬프트에 카드 목록과 함께 싣는다. */
export const CARD_GUIDE = [
  '- 카드·작업을 두고 한 말인지, 새 부탁인지, 질문인지는 대화 전체를 보고 당신이 정합니다. 앞에서 당신이 물은 것에 대한 답이면 그 물음대로 처리합니다(「차 4개로 바꿀까요?」 「맞아」 → change_work).',
  '- 적힌 그대로 하라는 말이면 approve_card, 내용을 바꾸거나 대신하거나 조건을 달면 change_work, 그만두라거나 하지 말라면 cancel_work 를 부릅니다. 카드를 바꾸는 말은 컴퓨터 도구·ask_permission 으로 새로 시작하지 않고 change_work 로만 합니다(바뀐 카드는 이어지는 작업이 띄웁니다).',
  '- 열린 카드의 물건을 수량 없이 「○○ 주문해 줘」라고만 하면 그 카드를 승인하라는 말입니다(approve_card). 다른 말이 오간 뒤여도 같습니다. 같은 물건 카드가 둘이면 어느 것인지 되묻고, 수량이 다르거나 「따로」가 있으면 승인이 아닙니다.',
  '- 열린 로그인 카드를 두고 「비밀번호를 모르겠어요」「비밀번호를 잊었어요」라고 하면 답만 하지 말고 cancel_work(password_unknown: true)로 그 카드를 닫습니다. 카드의 「비밀번호를 모르겠어요」 단추를 누른 것과 같습니다.',
  '- 열린 로그인 카드를 두고 「아이디가 생각 안 나」라고 하면 답만 하지 말고 cancel_work(username_unknown: true)로 그 카드를 닫습니다. 카드의 「아이디를 모르겠어요」 단추와 같습니다.',
  '- 로그인 방법 고르기 카드는 허락이 아닙니다. 「아무거나」처럼 맡기는 답이면 첫 번째 방법으로 approve_card 를 부릅니다.',
  '- 카드에 없는 물건·일을 시키는 말, 「따로」「별도로」「새로」「하나 더」처럼 더 시키는 말은 새 일입니다. 되묻지 않고 바로 시작하고, 카드는 그대로 둡니다. 새 일의 ask_permission 카드에는 새 일의 내용만 담습니다.',
  '- 어느 것을 두고 한 말인지 모르면 도구를 부르지 않고 이름을 들어 되묻습니다. 당신의 물음·제안에 「아니」라고만 한 것은 그 제안을 거두는 말이지 카드를 그만두라는 말이 아닙니다.',
  '- 도구를 부르지 않았으면 「바꿨어요」「그만뒀어요」「주문할게요」라고 말하지 않고, 같은 일을 새로 시작하지도 않습니다. 카드를 움직이면 결과는 작업이 말하므로 덧붙이는 글을 쓰지 않습니다.',
  '- 카드와 작업을 말할 때는 열린 것을 모두 말하거나 말하지 않습니다.',
].join('\n');
