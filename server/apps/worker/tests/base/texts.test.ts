import { describe, expect, it } from 'vitest';
import { AUTONOMY_OPTIONS } from '@pickle/protocol';
import { CHOICE_PROMPT, confirmText, introTexts, RECORD_STEP_LIMIT, taskRecordText, doneLineText, stoppedText, allStoppedText, saysUnfinished } from '@pickle/core/base/texts.js';

/** 첫 조각에 없는 기능. 고정 문구가 이런 일을 약속하면 안 된다(리뷰 F10 — #62 는 모델 프롬프트만 고쳤고 이 고정 문구가 남았다). */
const NOT_IN_FIRST_SLICE = /메일|일정|캘린더|메시지|문자/;

describe('온보딩 고정 문구', () => {
  it('「매번 허락 받기」 확인은 실제로 묻는 때를 말한다 — 모든 작업 앞에서 묻지는 않는다', () => {
    expect(confirmText('ask_always')).toContain('사이트를 바꾸거나 무언가 보내기 전에 먼저 여쭤볼게요');
    expect(confirmText('ask_always')).not.toContain('모든 작업');
  });

  it('자기소개·3택·확인 말풍선은 첫 조각에 있는 일(웹 조사·문서 정리)만 말한다', () => {
    const all = [...introTexts('지은'), CHOICE_PROMPT, ...AUTONOMY_OPTIONS.flatMap((o) => [o.title, o.description, confirmText(o.id) ?? ''])];
    for (const t of all) expect(t).not.toMatch(NOT_IN_FIRST_SLICE);
  });
  it('3택 질문은 명세 §2 문장', () => {
    expect(CHOICE_PROMPT).toBe('본격적으로 일을 맡기시기 전에, 제가 어디까지 알아서 해도 될까요?');
  });
});

describe('작업 기록 줄(#124)', () => {
  const step = (seq: number, label: string) => ({ seq, tool: 'browser_open', label });

  it('끝난 웹 일은 연 페이지를 함께 적어 다음 차례가 어디를 봤는지 안다', () => {
    const t = taskRecordText({ title: '👥 서울 인구 조사', status: 'succeeded', steps: [step(1, 'search.naver.com 페이지를 읽었어요'), step(2, 'jumin.mois.go.kr 페이지를 읽었어요'), step(3, 'jumin.mois.go.kr 페이지를 읽었어요')] });
    expect(t).toBe('[기록] 작업 「👥 서울 인구 조사」 — 완료. 컴퓨터 도구로 한 일: search.naver.com 페이지를 읽었어요 / jumin.mois.go.kr 페이지를 읽었어요');
  });

  it('단계가 없으면 제목·상태만', () => {
    expect(taskRecordText({ title: '조사', status: 'failed', steps: [] })).toBe('[기록] 작업 「조사」 — 실패');
  });

  it('단계가 많으면 뒤쪽만 남기고 줄인 수를 적는다', () => {
    const steps = Array.from({ length: RECORD_STEP_LIMIT + 3 }, (_, i) => step(i, `p${i}`));
    const t = taskRecordText({ title: '조사', status: 'succeeded', steps });
    expect(t).toContain('(앞의 3개 줄임) p3 / ');
    expect(t).not.toContain('p2 /');
  });
});

describe('한 일 줄', () => {
  it('결제를 보낸 시각을 부탁한 시각과 따로 적는다(#307)', () => {
    const line = doneLineText({ at: new Date('2026-12-22T01:00:00Z'), paidAt: [new Date('2026-12-22T03:30:00Z')], task: '차 주문', status: 'succeeded', declined: false, permissions: [] });
    expect(line).toContain('12:30에 결제·주문을 보냄');
  });

  it('거절한 허락에도 물을 때 수준이 남는다(#285)', () => {
    const line = doneLineText({ at: new Date(), task: '차 주문', status: 'succeeded', declined: true, permissions: [{ title: '차 주문', autonomy: 'ask_always', status: 'answered', answer: '주문하지 않기', answeredBy: 'button' }] });
    expect(line).toContain('물을 때 자율 수준: 「매번 허락 받기」');
  });
});

describe('멈춤 안내', () => {
  it('잘린 제목은 문장에 넣지 않는다', () => {
    expect(stoppedText('PC 에서 sleep…', [], false, false, 'none')).toMatch(/^그 일은 하지 않았어요\./);
    expect(stoppedText('PC 에서 sleep 60 실행해', [], false, false, 'none')).toMatch(/^「PC 에서 sleep 60 실행해」 일은 하지 않았어요\./);
    expect(allStoppedText([{ title: '긴 일…', actions: [], unsent: false }, { title: '짧은 일', actions: [], unsent: false }])).toMatch(/^맡긴 일 2건은 /);
  });
});

describe('찾지 못했다고 끝낸 답은 「완료」가 아니다', () => {
  it.each([
    'I couldn’t find the price of that lamp.',
    'Sorry, but I was unable to get any results from the store page.',
    '申し訳ありません、価格は見つかりませんでした。',
    '죄송해요, 그 램프의 가격을 찾지 못했어요.',
    'I couldn’t finish the price comparison. For reference, one lamp was $20.',
    'I was unable to complete the price comparison, but here is one price: $20.',
    'デスクライトの価格比較は、最後までできませんでした。参考までに19,000ウォンの商品がありました。',
    '죄송해요, 가격 비교를 끝까지 하지 못했어요. 참고로 19,000원짜리가 있었어요.',
  ])('%s', (answer) => expect(saysUnfinished(answer)).toBe(true));
  it.each([
    'I couldn’t find the price on the first site, but another store lists it.',
    'I couldn’t find the price on one site. Another store sells it for $20.',
    'I couldn’t find a reply with that information.',
    '価格は見つかりませんでしたが、在庫はあります。',
    '가격은 확인하지 못했지만 재고는 있어요.',
    'I found the price.',
    '価格比較をしました。2番目の店は注文ができませんでした。',
    '比較はできました。',
  ])('%s', (answer) => expect(saysUnfinished(answer)).toBe(false));
});
