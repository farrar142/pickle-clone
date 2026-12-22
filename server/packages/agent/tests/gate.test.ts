import { describe, expect, it } from 'vitest';
import { gateJudgement, isSmallTalk } from '../src/gate.js';
import { JUDGE_EXAMPLES, type AnswerJudgement, type OpenPermission } from '../src/judge.js';

const card = (requestId: string, item: string, qty: string): OpenPermission => ({
  requestId,
  title: `${item} ${qty} 주문`,
  rows: [{ label: '상품', value: item }, { label: '수량', value: qty }, { label: '가게', value: '쿠키 가게' }],
  options: [{ id: 'o1', label: '네, 주문해 주세요' }, { id: 'o2', label: '주문하지 않기' }],
});
const mug1 = card('m', '머그컵', '1개');
const mug2 = card('m', '머그컵', '2개');
const tea = card('t', '차', '1개');
const approve = (requestId: string): AnswerJudgement => ({ kind: 'answer', requestId, optionId: 'o1' });
const change = (requestId: string): AnswerJudgement => ({ kind: 'change', requestId, optionId: null });
const decline = (requestId: string): AnswerJudgement => ({ kind: 'answer', requestId, optionId: null, declines: true });
const other: AnswerJudgement = { kind: 'other', requestId: null, optionId: null };

describe('판정 다시 보기(#299)', () => {
  it.each(['이제 알아서 해도 돼', '알아서 해', '앞으로는 묻지 말고 해 줘', '머그컵 말고 다른 거 없어?', '고마워', '2개 해 줘', '차 주문해 줘'])('모델이 승인이라 해도 「%s」은 승인하지 않는다', (say) => {
    expect(gateJudgement(approve('m'), say, [mug1]).judged.kind).toBe('other');
  });

  it.each(['응', '응 해줘', '네, 주문해 주세요', '좋아 진행해', '그래 주문해', '머그컵 주문해 줘', '응 해줘. 앞으로 쿠키 가게는 그냥 해', '5천 원 넘으면 하지 마'])('「%s」은 답으로 받는다', (say) => {
    const judged = say.includes('넘으면') ? { ...approve('m'), optionId: null } : approve('m');
    expect(gateJudgement(judged, say, [mug1]).judged.kind).toBe('answer');
  });

  it('카드가 여럿인데 어느 것인지 말에 없으면 승인하지 않고 되묻는다', () => {
    const g = gateJudgement(approve('m'), '응 해줘', [mug1, tea]);
    expect(g.judged.kind).toBe('other');
    expect(g.ask?.reason).toBe('which');
    expect(gateJudgement(approve('t'), '차는 주문해 줘', [mug1, tea]).judged.kind).toBe('answer');
  });

  it('바꾸는 말이 놓쳐지면 되묻는다', () => {
    const g = gateJudgement(other, '차 2개로 바꿔 줘', [mug2, tea]);
    expect(g.ask).toEqual({ reason: 'unchanged', titles: ['차 1개 주문'] });
  });

  it('카드에 없는 물건을 그냥 시키는 말은 카드를 닫지 않는다', () => {
    expect(gateJudgement(change('m'), '쿠키 1개 주문해 줘', [mug2]).judged.kind).toBe('other');
    expect(gateJudgement(change('m'), '쿠키 1개 더 따로 주문해 줘', [mug2]).judged.kind).toBe('other');
    expect(gateJudgement(change('m'), '차 1개만 주문해 줘', [mug2]).judged.kind).toBe('other');
  });

  it.each(['3개로 바꿔서 해 줘', '아니 차로 해 줘', '차도 같이 주문해 줘', '머그컵 3개 주문해 줘', '2개 해 줘', '하나 더 추가해 줘'])('「%s」은 바꾸는 말로 받는다', (say) => {
    expect(gateJudgement(change('m'), say, [mug1]).judged.kind).toBe('change');
  });

  it('그만두는 말이 없으면 닫지 않는다', () => {
    expect(gateJudgement(decline('m'), '고마워', [mug1]).judged.kind).toBe('other');
    expect(gateJudgement(decline('m'), '아니 됐어', [mug1]).judged.kind).toBe('answer');
    expect(gateJudgement({ ...other, kind: 'cancel', all: true }, '다 그만둬', [mug1, tea]).judged.all).toBe(true);
    expect(gateJudgement({ ...other, kind: 'cancel', all: true }, '그만해', [mug1, tea]).judged.all).toBeUndefined();
  });

  it('부른 물건의 카드가 아닌 것은 닫지 않는다', () => {
    expect(gateJudgement(decline('m'), '차는 하지 마', [mug1, tea]).judged.kind).toBe('other');
  });

  it('같은 물건이 카드와 작업에 있으면 「쿠키 말고 차로」는 되묻는다', () => {
    const g = gateJudgement(change('c'), '쿠키 말고 차로', [card('c', '쿠키 세트', '1개')], [{ taskId: 'x', title: '쿠키 세트 주문', asked: '쿠키 주문해 줘', step: null }]);
    expect(g.judged.kind).toBe('other');
    expect(g.ask?.reason).toBe('which');
  });

  it('지시문의 말 묶음에서 답·바꾸는 말은 그대로 통과한다', () => {
    const cookie = card('c', '쿠키 세트', '1개');
    for (const { say, kind } of JUDGE_EXAMPLES.filter((e) => e.kind !== 'other')) {
      const judged: AnswerJudgement = kind === 'change' ? change('c') : say.includes('하지') ? { ...approve('c'), optionId: null, declines: !say.includes('넘으면') || undefined } : approve('c');
      expect(gateJudgement(judged, say, [cookie]).judged.kind, say).toBe(kind);
    }
  });

  it('감사뿐인 말', () => {
    expect(['고마워', '응 고마워!', '정말 감사합니다 ㅎㅎ'].every(isSmallTalk)).toBe(true);
    expect(['응', '좋아', '고마워, 차도 주문해 줘'].some(isSmallTalk)).toBe(false);
  });
});
