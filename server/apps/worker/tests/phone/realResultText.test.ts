import { describe, expect, it } from 'vitest';
import { realResultMessage, type RealResultInput } from '@pickle/core/phone/realPhoneResult.js';
import { localize, type PhoneOutcome } from '@pickle/protocol';

const OUTCOMES: PhoneOutcome[] = ['done', 'not_done', 'needs_owner', 'cut', 'refused', 'identity_required', 'voicemail', 'ars_failed', 'wrong_number', 'no_speech'];

describe('결과 글', () => {
  it('영어·일본어로 옮기면 한국어가 남지 않는다', () => {
    const left = new Set<string>();
    for (const kind of ['book', 'change', 'cancel', 'ask', 'tell'] as const) {
      const base: RealResultInput = { label: 'Garam', kind, personal: false, status: 'completed', outcome: 'done', result: null, answered: true, greeted: true, openQuestion: false, connectedSeconds: 30, reservedMinutes: 5, existing: null, said: [] };
      const inputs: RealResultInput[] = [
        ...(['no_answer', 'declined', 'failed'] as const).flatMap((status) => [{ ...base, status }, { ...base, status, personal: true, answered: false }]),
        ...OUTCOMES.flatMap((outcome) => [
          { ...base, result: { outcome, agreed: 'unclear' as const } },
          { ...base, result: { outcome, agreed: 'no' as const }, openQuestion: true, greeted: false },
          { ...base, result: { outcome, agreed: 'unclear' as const, numberAsked: true, numberLeft: false } },
          { ...base, result: { outcome, agreed: 'unclear' as const, endedBy: 'other' as const, early: true } },
        ]),
      ];
      for (const input of inputs) for (const locale of ['en', 'ja'] as const) for (const row of localize(locale, realResultMessage(input).text).split('\n')) if (/[가-힣]/.test(row)) left.add(row);
    }
    expect([...left]).toEqual([]);
  });
});
