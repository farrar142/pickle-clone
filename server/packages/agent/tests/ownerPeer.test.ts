import { describe, expect, it } from 'vitest';
import { appointmentLines, namesRecipient, parseRememberInput, peerLines, ownerPeerToolSet } from '../src/ownerPeer.js';

describe('받는 사람 자리', () => {
  it.each(['민수한테 토요일 되는지 물어봐', '민수에게 전해줘', '민수님께 여쭤봐', '민수씨 시간 되나', '민수랑 밥 먹을 날 잡아', '지민이한테 물어봐', '민수', '민수?'])('%s', (text) => {
    expect(namesRecipient(text, text.startsWith('지민') ? '지민' : '민수')).toBe(true);
  });

  it.each(['민수가 토요일 된대', '민수네 집 근처 맛집', '김민수한테 물어봐', '어제 민수 봤어'])('%s 는 아니다', (text) => {
    expect(namesRecipient(text, '민수')).toBe(false);
  });

  it.each(['佐藤さんに土曜日空いてるか聞いて', '佐藤に聞いて', '佐藤くんと相談して'])('일본어로 부른 별명: %s', (text) => expect(namesRecipient(text, '佐藤')).toBe(true));
  it('일본어에서도 다른 말의 일부는 아니다', () => expect(namesRecipient('佐藤の家の近くの店', '佐藤')).toBe(false));

  it('별명의 정규식 글자는 글자 그대로다', () => {
    expect(namesRecipient('a(1)한테 물어봐', 'a(1)')).toBe(true);
    expect(namesRecipient('a1한테 물어봐', 'a(1)')).toBe(false);
  });
});

describe('도구와 프롬프트', () => {
  it('줄 것만 준다', () => {
    expect(Object.keys(ownerPeerToolSet({ talk: false, cancel: false, remember: true, invite: false }))).toEqual(['remember_fact']);
    expect(Object.keys(ownerPeerToolSet({ talk: false, cancel: false, remember: false, invite: false }))).toEqual([]);
  });

  it('모르는 분류는 「그 밖」', () => {
    expect(parseRememberInput({ text: '화요일마다 투석', category: 'medical' })).toEqual({ ok: true, text: '화요일마다 투석', category: 'other' });
  });

  it('같은 별명은 뒤 4자를 붙인다', () => {
    const text = peerLines({ contacts: [{ id: 'x-1111', alias: '민수' }, { id: 'x-2222', alias: '민수' }, { id: 'x-3333', alias: '지은' }], errands: [], awaitingMe: [] }).join('\n');
    expect(text).toContain('「민수」 (뒤 4자 1111)');
    expect(text).toContain('「민수」 (뒤 4자 2222)');
    expect(text).not.toContain('뒤 4자 3333');
    // 그룹 이름은 그 사람 줄에 붙고, 여럿에게 한 번에 보내지 않는다(명세 16 §9).
    const grouped = peerLines({ contacts: [{ id: 'x-1111', alias: '민수', groups: ['동아리', '밴드'] }], errands: [], awaitingMe: [] }).join('\n');
    expect(grouped).toContain('「민수」 · 그룹 「동아리」, 「밴드」');
    expect(grouped).toContain('한 명씩');
    expect(text).not.toContain('한 명씩');
    // 번호 연락처가 있으면 목록에 없는 이름은 찾아본 뒤에 없다고 한다. 피클 연락처가 하나도 없어도 같다.
    expect(text).not.toContain('find_phonebook');
    for (const contacts of [[], [{ id: 'x-1111', alias: '민수' }]]) {
      expect(peerLines({ contacts, errands: [], awaitingMe: [], phonebook: true }).join('\n')).toContain('find_phonebook 으로 먼저 찾고');
    }
  });

  it('받은 친구 요청은 연락처 화면에서 답하라고 싣는다. 연락처가 없어도 같다', () => {
    const text = peerLines({ contacts: [], errands: [], awaitingMe: [], friendRequests: ['지은'] }).join('\n');
    expect(text).toContain('받은 친구 요청');
    expect(text).toContain('「지은」');
    expect(text).toContain('연락처 화면');
  });

  it('약속은 시각·장소를, 취소한 것은 장소 없이 낸다', () => {
    const at = new Date('2026-12-26T10:00:00Z');
    const lines = appointmentLines([
      { startsAt: at, alias: '민수', place: '강남역 11번 출구', cancelled: false },
      { startsAt: at, alias: '지은', place: '홍대', cancelled: true },
    ]);
    expect(lines).toContain('- 2026년 12월 26일 (토) 19:00 · 상대 「민수」 · 장소 「강남역 11번 출구」');
    expect(lines).toContain('- 취소됨: 2026년 12월 26일 (토) 19:00 · 상대 「지은」 (이 약속은 쓰지 않는다)');
    expect(appointmentLines([])).toEqual([]);
  });
});
