import { buildRealPhoneContext, PHONE_REPLY_SYSTEM } from '@pickle/agent';
import { describe, expect, it } from 'vitest';
import { reply, type LlmRequest } from '../../src/dev/devLlmRules.js';

const run = (r: LlmRequest) => reply(r, {} as never);

/** 통화의 한 차례. [lines] 는 `>` 로 시작하면 피클의 말, 아니면 상대의 말. */
function turn(lines: string[], instruction?: string) {
  const { system, messages } = buildRealPhoneContext({
    pickleName: '피클', ownerName: '민수', label: '확인 식당', kind: 'book', purpose: '자리 예약', terms: '1월 2일 토요일 오후 7시, 2명', existing: '', disclose: [], myNumber: null, today: '12월 29일 화요일',
    lines: lines.map((l) => (l.startsWith('>') ? { speaker: 'pickle' as const, text: l.slice(1) } : { speaker: 'other' as const, text: l })),
    ...(instruction ? { instruction } : {}),
  });
  return run({ system, messages: messages as LlmRequest['messages'], tools: [{ name: 'end_call' }] as LlmRequest['tools'] });
}
const names = (blocks: ReturnType<typeof run>) => blocks.map((b) => (b.type === 'tool_use' ? b.name : b.type));

describe('가짜 모델의 실제 전화', () => {
  it('번호가 적힌 부탁은 phone_call 이 되고, 번호가 없으면 번호를 달라고 한다', () => {
    const chat = (said: string) =>
      run({ system: '실제로 걸리는 전화이고', messages: [{ role: 'user', content: `[지금] 2026년 12월 29일 (화) 12:00 (한국 시간)\n${said}` }], tools: [{ name: 'phone_call' }] as LlmRequest['tools'] });
    expect(chat('확인 식당 02-0000-0011에 1월 2일 저녁 7시 2명 예약 전화해 줘')).toEqual([
      expect.objectContaining({ name: 'phone_call', input: expect.objectContaining({ kind: 'book', contact: '확인 식당', number: '0200000011', terms: { date: '2027-01-02', time: '19:00', people: 2 } }) }),
    ]);
    // 숫자로 끝나는 상호는 번호와 나눠 그대로 남긴다.
    for (const [said, contact] of [['확인 식당 ab0 02-0000-0011', '확인 식당 ab0'], ['CU 청담 1020 (02-0000-0011)', 'CU 청담 1020']]) {
      expect(chat(`${said}에 1월 2일 저녁 7시 예약 전화해 줘`)).toEqual([expect.objectContaining({ input: expect.objectContaining({ contact, number: '0200000011' }) })]);
    }
    expect(names(chat('확인 식당에 1월 2일 예약 전화해 줘'))).toEqual(['text']);
  });

  it('예약까지: 용건 → 되읽기 → 확정', () => {
    expect(names(turn(['>안녕하세요', '네'], '[차례] 용건과 첫 물음을 한두 문장으로 말합니다.'))).toEqual(['say']);
    const confirmed = turn(['>안녕하세요', '네, 말씀하세요', '>예약 가능할까요?', '네, 가능합니다']);
    expect(confirmed).toEqual([expect.objectContaining({ name: 'confirm_back', input: { date: expect.stringMatching(/^\d{4}-01-02$/), time: '19:00', people: 2 } })]);
    expect(turn(['>확인할게요. 맞을까요?', '네, 맞아요'])).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'end_call', input: { outcome: 'done', agreed: 'yes' } })]));
  });

  it.each([
    ['그 시간은 다 찼어요. 저녁 여덟 시는 어떠세요?', ['ask_owner']],
    ['죄송하지만 그날은 예약이 어렵습니다', ['say', 'end_call']],
    ['인공지능 전화는 받지 않아요. 다시 전화하지 마세요', ['end_call']],
  ])('%s', (heard, out) => expect(names(turn(['>예약 가능할까요?', heard]))).toEqual(out));

  it('자동 안내는 1번을 누르고 음성 사서함은 알아본다', () => {
    const check = '[차례] 지금 들린 말이 무엇인지 line_kind 를 부릅니다.';
    expect(names(turn(['예약은 일 번을 눌러 주세요'], check))).toEqual(['line_kind', 'send_dtmf']);
    expect(turn(['삐 소리 뒤에 메시지를 남겨 주세요'], check)).toEqual([expect.objectContaining({ input: { kind: 'voicemail' } })]);
  });

  it('되읽은 뒤의 말을 분류한다', () => {
    const classify = (heard: string) => run({ system: PHONE_REPLY_SYSTEM, messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify({ said: '맞을까요?', heard }) }] }] });
    expect(classify('네, 맞아요')).toEqual([{ type: 'text', text: '{"reply":"yes"}' }]);
    expect(classify('아니요')).toEqual([{ type: 'text', text: '{"reply":"no"}' }]);
  });
});
