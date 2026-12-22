import { describe, expect, it } from 'vitest';
import type { OpenPermission, RunningTask } from '../src/cards.js';
import { canApprove, canClose, isBlanketDelegation, isSmallTalk, type Reply } from '../src/gate.js';

const card = (requestId: string, item: string, qty: string): OpenPermission => ({
  requestId,
  title: `${item} ${qty} 주문`,
  rows: [{ label: '상품', value: item }, { label: '수량', value: qty }, { label: '가게', value: '쿠키 가게' }],
  options: [{ id: 'o1', label: '네, 주문해 주세요' }, { id: 'o2', label: '주문하지 않기', declines: true }],
});
const mug = card('m', '머그컵', '4개');
const cookie = card('c', '쿠키', '1개');
const both = [mug, cookie];
const reply = (text: string, ...after: string[]): Reply => ({ text, after: new Set(after) });

describe('채팅 승인의 안전장치', () => {
  it.each(['응', '응 해줘', '네, 주문해 주세요', '좋아 진행해', '머그컵 주문해 줘', '응 해줘. 앞으로 쿠키 가게는 그냥 해'])('카드 한 장, 물은 것 없음: 「%s」', (say) => {
    expect(canApprove(say, mug, [mug], false)).toBe(true);
  });

  it.each(['이제 알아서 해도 돼', '머그컵 말고 다른 거 없어?', '고마워', '2개 해 줘', '차 주문해 줘', '역시 차가 낫겠어', '주문하지 않기', '하지 마', '응?', '5천 원 넘으면 하지 마'])('승인이 아니다: 「%s」', (say) => {
    expect(canApprove(say, mug, [mug], false)).toBe(false);
  });

  it('다른 말이 오간 뒤의 「○○ 주문해 줘」도 승인이고, 수량이 다르거나 같은 물건이 둘이면 아니다(#327)', () => {
    expect(canApprove('머그컵 주문해 줘', mug, [mug], true)).toBe(true);
    expect(canApprove('머그컵 3개 주문해 줘', mug, [mug], true)).toBe(false);
    const other = card('m2', '머그컵', '4개');
    expect(canApprove('머그컵 주문해 줘', mug, [mug, other], true)).toBe(false);
  });

  it('피클이 다른 말을 한 뒤에는 「응」「맞아」로 승인하지 않고, 물건을 부르면 된다', () => {
    for (const say of ['응', '맞아', '응 해 줘']) expect(canApprove(say, mug, [mug], true), say).toBe(false);
    expect(canApprove('머그컵 해 줘', mug, [mug], true)).toBe(true);
    expect(canApprove('응 둘 다 해 줘', mug, [mug], true)).toBe(true);
  });

  it('카드가 여럿이면 하나를 가리키거나 모두를 시켜야 한다', () => {
    expect(canApprove('응', mug, both, false)).toBe(false);
    expect(canApprove('응 해 줘', cookie, both, false)).toBe(false);
    expect(canApprove('쿠키는 해 줘', cookie, both, false)).toBe(true);
    expect(canApprove('쿠키는 해 줘', mug, both, false)).toBe(false);
    for (const c of both) expect(canApprove('머그컵이랑 쿠키 둘 다 해 줘', c, both, true)).toBe(true);
  });
});

describe('닫기의 안전장치', () => {
  const cancel = (say: string, ids: string[], open = both, r: Reply | null = null, running: RunningTask[] = []) => canClose(say, ids, open, running, r, true);

  it('물은 적 없는 「응」「고마워」로는 닫지 않는다', () => {
    for (const say of ['응', '맞아', '고마워', '응 해 줘']) expect(cancel(say, ['m'], [mug]), say).toBe(false);
    const change = reply('머그컵 4개 대신 차 4개로 주문할까요?', 'm');
    expect(canClose('맞아', ['m'], [mug], [], change, false)).toBe(true);
    expect(cancel('맞아', ['m'], [mug], change)).toBe(false);
    expect(cancel('응', ['m'], [mug], reply('머그컵 주문을 그만둘까요?', 'm'))).toBe(true);
  });

  it('카드가 한 장이면 물건 이름이 없어도 닫는다', () => {
    for (const say of ['역시 차가 낫겠어', '아니 차로 해 줘', '2개만']) expect(canClose(say, ['m'], [mug], [], null, false), say).toBe(true);
  });

  it('말이 부른 것만 닫는다', () => {
    expect(cancel('머그컵 카드', ['m'])).toBe(true);
    expect(cancel('머그컵 카드', ['c'])).toBe(false);
    expect(cancel('쿠키', ['m', 'c'])).toBe(false);
    expect(cancel('쿠키 말고 다 취소', ['m'])).toBe(true);
  });

  it('여럿인데 부른 것이 없으면 「전부」·그만두라는 말·피클이 그 하나를 물은 것만', () => {
    expect(cancel('아니 차로 해 줘', ['m'])).toBe(false);
    expect(cancel('아니 차로 해 줘', ['m', 'c'])).toBe(false);
    expect(cancel('전부 취소해', ['m', 'c'])).toBe(true);
    expect(cancel('그만해', ['m', 'c'])).toBe(true);
    expect(cancel('그만해', ['m'])).toBe(false);
    expect(cancel('그거 해 줘 말고', ['c'], both, reply('쿠키를 2개로 바꿀까요?', 'm', 'c'))).toBe(true);
    expect(cancel('그거 말고', ['m'], both, reply('머그컵과 쿠키 가운데 어느 쪽인가요?', 'm', 'c'))).toBe(false);
  });

  it('도는 작업도 대상이다', () => {
    const tea: RunningTask = { taskId: 't', title: '차 주문', asked: '차 주문해 줘', step: null };
    expect(cancel('차는 하지 마', ['t'], [mug], null, [tea])).toBe(true);
    expect(cancel('차는 하지 마', ['m'], [mug], null, [tea])).toBe(false);
  });
});

describe('그 밖의 글 규칙', () => {
  it('감사뿐인 말', () => {
    expect(['고마워', '응 고마워!', '정말 감사합니다 ㅎㅎ'].every(isSmallTalk)).toBe(true);
    expect(['응', '좋아', '고마워, 차도 주문해 줘'].some(isSmallTalk)).toBe(false);
  });

  it('두루 맡기는 말', () => {
    expect(isBlanketDelegation('앞으로는 묻지 말고 해')).toBe(true);
    expect(isBlanketDelegation('앞으로 이메일은 묻지 말고 보내')).toBe(false);
  });
});
