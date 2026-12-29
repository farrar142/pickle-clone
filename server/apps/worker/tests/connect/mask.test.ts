import { describe, expect, it } from 'vitest';
import { isSensitiveMail, maskOutside, stripLinks } from '@pickle/core/connect/mask.js';

describe('바깥 내용 가리기', () => {
  it('링크를 지우고 메일 주소는 남긴다', () => {
    for (const link of ['https://a.example.com/reset?t=abc', 'www.example.com', 'bit.ly/3xYz', 'example.co.kr/path', 'evil.com', 'intent://x#Intent;end', 'mailto:a@b.co'])
      expect(maskOutside(`여기 ${link} 눌러`)).toBe('여기 (링크) 눌러');
    expect(maskOutside('haneul@example.com 에게')).toBe('haneul@example.com 에게');
    expect(stripLinks('[설명](https://x.io/a) 끝. 다음')).toBe('설명 끝. 다음');
    expect(stripLinks('(https://x.io/a) 3.5배 v1.2')).toBe('((링크)) 3.5배 v1.2');
  });

  it('인증번호·카드번호를 가리고 금액·날짜·시각은 둔다', () => {
    expect(maskOutside('인증번호 482913 입력')).toBe('인증번호 (번호) 입력');
    expect(maskOutside('코드 123-456')).toBe('코드 (번호)');
    expect(maskOutside('인증 코드: 4821')).toBe('인증 코드: (번호)');
    expect(maskOutside('your code is AB-93KD1')).toContain('(번호)');
    expect(maskOutside('4111 1111 1111 1111')).not.toContain('1111 1111');
    expect(maskOutside('39,000원 12000원 2026-12-23 15:00')).toBe('39,000원 12000원 2026-12-23 15:00');
  });

  it('민감한 메일을 알아본다', () => {
    expect(isSensitiveMail({ from: 'a@b.com', subject: '[알림] 비밀번호 재설정 안내' })).toBe(true);
    expect(isSensitiveMail({ from: '새빛은행 <no-reply@b.com>', subject: '안내' })).toBe(true);
    expect(isSensitiveMail({ from: '하늘 <h@example.com>', subject: '회의 시간' })).toBe(false);
  });
});
