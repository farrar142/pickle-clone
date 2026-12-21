import { describe, expect, it } from 'vitest';
import { AUTONOMY_OPTIONS } from '@pickle/protocol';
import { CHOICE_PROMPT, confirmText, introTexts } from '../src/texts.js';

/** 첫 조각에 없는 기능. 고정 문구가 이런 일을 약속하면 안 된다(리뷰 F10 — #62 는 모델 프롬프트만 고쳤고 이 고정 문구가 남았다). */
const NOT_IN_FIRST_SLICE = /메일|일정|캘린더|메시지|문자/;

describe('온보딩 고정 문구', () => {
  it('자기소개·3택·확인 말풍선은 첫 조각에 있는 일(웹 조사·문서 정리)만 말한다', () => {
    const all = [...introTexts('지은'), CHOICE_PROMPT, ...AUTONOMY_OPTIONS.flatMap((o) => [o.title, o.description, confirmText(o.id) ?? ''])];
    for (const t of all) expect(t).not.toMatch(NOT_IN_FIRST_SLICE);
  });
  it('3택 질문은 명세 §2 문장', () => {
    expect(CHOICE_PROMPT).toBe('본격적으로 일을 맡기시기 전에, 제가 어디까지 알아서 해도 될까요?');
  });
});
