import { describe, expect, it } from 'vitest';
import { appScreenToolSet, buildSystemPrompt, parsePermissionInput, TAKEOVER_GUIDES, VAULT_GUIDES } from '../src/index.js';

const base = { userName: 'a', pickleName: 'b', computer: true };

/** 명세 21 §16.9 의 말과 지침. */
describe('피클의 말과 지침', () => {
  it('정해진 것과 누가 정했는지를 나누고, 꼭 필요한 것만 되묻는다', () => {
    const p = buildSystemPrompt(base);
    expect(p).toContain('아직 정해지지 않은 것, 누가 정했는지를 나눠 말합니다');
    expect(p).toContain('꼭 필요한 조건만');
    expect(p).toContain('중요한 선택에는 짧은 까닭');
  });

  it('후보는 셋 이상도 선택지로 보인다', () => {
    const card = (n: number) => parsePermissionInput({ emoji: '🍽', title: '저녁 예약', rows: [{ label: '시각', value: '7시' }], options: Array.from({ length: n }, (_, i) => ({ label: `후보 ${i + 1}`, declines: i === n - 1 })) });
    expect(card(4).ok).toBe(true);
    expect(card(6).ok).toBe(true);
    expect(card(7).ok).toBe(false);
  });

  it('늘어난 금액을 먼저 보이고, 결제·예약 뒤에는 확인 번호를 알린다', () => {
    expect(VAULT_GUIDES.join('\n')).toContain('늘어난 만큼');
    expect(buildSystemPrompt(base)).toContain('확인 번호(주문·예약 번호)');
  });

  it('휴대폰 앱 승인은 채팅으로 알려 달라 하고 화면을 둔다', () => {
    expect(TAKEOVER_GUIDES.join('\n')).toContain('「휴대폰 앱에서 승인한 뒤 알려 주세요」');
    expect(buildSystemPrompt(base)).not.toContain('request_takeover 를 부른다');
  });

  it('대화로 넓혀 말해 달라면 저장되지 않는다고 알리고 당부에 적게 한다', () => {
    const description = JSON.stringify(appScreenToolSet({ feedback: false }));
    expect(description).toContain('넓히는 말 포함');
    expect(description).toContain('당부에 적어 저장');
  });
});
