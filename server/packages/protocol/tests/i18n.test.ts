import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findBundle } from '../src/bundles.js';
import { languageOf, localeOf, localize, localizeBundle, localizeDeep, localizeOp } from '../src/i18n.js';
import { realPhoneRows } from '../src/phoneCard.js';

/** 서버가 만드는 글의 언어(명세 16 §10). */
describe('서버가 만드는 글의 언어', () => {
  it('Accept-Language 의 앞 언어를 고르고 모르면 한국어다', () => {
    expect([localeOf('en-US,en;q=0.9'), localeOf('ja'), localeOf('fr'), localeOf(undefined)]).toEqual(['en', 'ja', 'ko', 'ko']);
  });

  it('한국어 사용자에게는 글이 그대로다', () => {
    expect(localize('ko', '로그인이 필요해요.')).toBe('로그인이 필요해요.');
  });

  it('고정 글과 빈칸 있는 글을 옮긴다', () => {
    expect(localize('en', '로그인이 필요해요.')).toBe('You need to sign in.');
    expect(localize('ja', '로그인이 필요해요.')).toBe('ログインが必要です。');
    expect(localize('en', '새 메일 — 「Alice」 「invoice」')).toBe('New mail — “Alice” “invoice”');
  });

  it('브리핑의 스텁 날씨 줄은 5개 언어에서 시험용 표시가 남는다', () => {
    const line = 'Sunny · 최저 15°C 최고 24°C · 출처: 시험용';
    expect((['ko', 'en', 'ja', 'zh-Hant', 'tr'] as const).map((l) => localize(l, line))).toEqual([
      line,
      'Sunny · Low 15°C, high 24°C · Source: test',
      'Sunny・最低15°C 最高24°C・出典: テスト用',
      'Sunny · 最低 15°C 最高 24°C · 來源：測試用',
      'Sunny · En düşük 15°C, en yüksek 24°C · Kaynak: deneme amaçlı',
    ]);
  });

  it('짧은 틀은 사용자가 쓴 한국어에 맞지 않는다', () => {
    expect(localize('en', '오늘 할 일')).toBe('오늘 할 일');
    expect(localize('en', '3분')).toBe('3 min');
  });

  it('카드의 라벨은 뒤의 말이 한글이어도 옮긴다', () => {
    const card = { options: [{ label: '그만두기', myAnswer: '내 답: 그만두기' }], resultNote: '내 답: 하나만 해 줘', resultText: '이대로는 주문하지 않았어요\n내 답: 네' };
    expect(localizeDeep('en', card, true)).toMatchObject({ options: [{ label: 'Quit', myAnswer: 'My answer: Quit' }], resultNote: 'My answer: 하나만 해 줘' });
    expect(localizeDeep('ja', card, true).resultText).toMatch(/\n私の回答: 네$/);
  });

  it('날짜 틀의 요일을 옮긴다', () => {
    expect(localize('en', '매주 월요일 09:00')).toBe('Every week (Mon) 09:00');
    expect(localize('ja', '12월 26일 (토)')).toBe('12月26日（土）');
    // 앱이 읽어 제 언어로 그리는 제안 시각은 그대로 둔다.
    expect(localize('en', '2026년 12월 26일 (토) 19:00')).toBe('2026년 12월 26일 (토) 19:00');
  });

  it('표에 없는 글은 그대로 두고, 여러 줄은 줄마다 옮긴다', () => {
    expect(localize('en', '내일 보자')).toBe('내일 보자');
    expect(localize('en', '통화 종료\n응답 없음')).toBe('Call ended\nNo answer');
  });

  it('보이는 자리의 글만 옮기고 사용자가 확인하는 값은 그대로다', () => {
    expect(localizeDeep('en', { statusText: '응답 없음', rows: [{ label: '시각', value: '확정' }], label: '주소', name: '실패' })).toEqual({ statusText: 'No answer', rows: [{ label: 'Time', value: '확정' }], label: '주소', name: '실패' });
    // 저장해 둔 카드의 제목은 사용자·모델이 지었을 수 있어 짧으면 그대로다.
    expect(localizeDeep('en', { title: '주소' }, true)).toEqual({ title: '주소' });
    expect(localizeOp('en', { op: 'replace', path: '/rows/0/value', value: '확정' }).value).toBe('확정');
    expect(localizeOp('en', { op: 'replace', path: '/statusText', value: '응답 없음' }).value).toBe('No answer');
  });

  it('긴 글은 곧 끝난다', () => {
    const long = ['가나다라 '.repeat(2000), 'abcd '.repeat(2000), '「가」에서 '.repeat(1500), '님일로확인 '.repeat(1500)];
    for (const text of long) {
      const at = performance.now();
      localize('en', text);
      const ms = performance.now() - at;
      console.log(text.length, text.slice(0, 4), ms.toFixed(1));
      expect(ms).toBeLessThan(500);
    }
  });

  it('카드 번들의 글을 옮기고 식은 남긴다', () => {
    const text = JSON.stringify(localizeBundle('en', findBundle('task-card@1')!));
    expect(text).toContain('Done · {{ fmtAgo(state.finishedAt, now) }}');
    expect(text).toContain("state.status == 'running'");
    expect(text).not.toMatch(/[가-힣]/);
  });
});

describe('영어·일본어에서 남던 글', () => {
  it('마디를 이어 만든 줄, 날짜·시각 빈칸, 서버가 붙인 짧은 제목을 옮긴다', () => {
    expect(localize('en', 'Bright Dental · 예약했다고 답했어요\n12월 26일 오후 3시 · Alex 이름으로')).toBe('Bright Dental · They said it’s booked\n12/26 3 p.m. · Under the name Alex');
    expect(localize('en', '12월 26일 오전 9시~오전 11시')).not.toBe('12월 26일 오전 9시~오전 11시');
    expect(localizeDeep('en', { title: '전화 대행' }, true).title).not.toBe('전화 대행');
    expect(localizeDeep('en', { title: '맛집 조사' }, true).title).toBe('맛집 조사');
  });

  it('전화 결과의 조건 줄은 확인 카드와 같은 날짜·이름 꼴이다', () => {
    const text = '바른치과 · 예약했다고 답했어요\n1월 2일 (토) 오후 6시 · 2명 · 점검 이름으로';
    expect(localize('en', text).split('\n')[1]).toBe('Sat, Jan 2, 6:00 PM · 2 people · Under the name 점검');
    expect(localize('ja', text).split('\n')[1]).toBe('1月2日（土） 午後6時 · 2名 · 점검の名前で');
  });

  it('실시간으로 더하는 단계의 글도 옮긴다', () => {
    const step = { seq: 1, tool: 'browser_screenshot', label: '화면을 찍었어요' };
    expect(localizeOp('en', { op: 'add', path: '/steps/-', value: step }).value).toEqual({ ...step, label: expect.not.stringMatching(/[가-힣]/) });
  });

  it('방금 쓴 말의 언어를 안다', () => {
    expect(['What can you do?', '3万ウォン以下のライトを比較して', '「안녕하세요」 means what?', '서준이에게 전화해 줘', '02-123-4567'].map((said) => languageOf(said))).toEqual(['en', 'ja', 'en', 'ko', null]);
  });
});

describe('전화 확인 카드의 다른 언어', () => {
  const rows = (locale: 'en' | 'ja') => {
    const card = { rows: realPhoneRows({ kind: 'book', purpose: '저녁 예약', terms: { date: '2027-01-02', time: '18:00', people: 2, name: '김피클', shown: 'table booking' }, existing: null, disclose: [] }) };
    return Object.fromEntries(localizeDeep(locale, card).rows.map((r) => [r.label, r.value]));
  };

  it('용건의 이름과 첫 글자, 한글 예약자 이름, 요일을 붙인 날짜가 그 언어다', () => {
    expect(rows('en')).toMatchObject({ Purpose: 'Booking · table booking', 'OK to confirm': 'Sat, Jan 2, 6:00 PM · 2 people · Under the name 김피클' });
    expect(Object.values(rows('ja'))).toContain('1月2日（土） 午後6時 · 2名 · 김피클の名前で');
  });
});

describe('끼워 넣는 말', () => {
  it('서버가 빈칸에 넣는 짧은 낱말도 옮긴다', () => {
    expect(localize('en', '메일을 읽었어요. 알게 된 것 2개는 「피클이 아는 것」에서 확인해 주세요.')).toBe('Read mail. Check what I learned (2) under “What Pickle knows”.');
    expect(localize('en', '구글을 연결했어요. 매일 아침 메일을 모아 알려 드릴까요?')).toBe('Google is connected. Should I send you a mail summary every morning?');
    expect(localize('en', '1명')).toBe('1 person');
    expect(localize('ja', '네이버 메일을 연결했어요. 매일 아침 일정을 모아 알려 드릴까요?')).toBe('Naverメールを連携しました。毎朝予定をまとめてお知らせしますか？');
  });
  it('연습 전화 카드의 제목과 결과 줄의 머리를 옮긴다', () => {
    expect(localize('en', '연습 전화를 걸까요?')).toBe('Make a practice call?');
    expect(localize('en', '연습 전화 · 확인 치과')).toBe('Practice call · 확인 치과');
  });
});

describe('연결 화면이 대신 보내는 말', () => {
  // 서비스 소개 화면의 「연결」이 채팅에 보내는 말(명세 25 §5). 이름이 한글이어도 답은 앱의 언어다.
  const said = [
    ['ko', 'values', '%1$s 연결해 줘'],
    ['en', 'values-en', 'Please connect "%1$s"'],
    ['ja', 'values-ja', '「%1$s」を連携して'],
    ['zh-Hant', 'values-zh', '請幫我連結「%1$s」'],
    ['tr', 'values-tr', '"%1$s" hizmetini bağla'],
  ] as const;

  it.each(said)('%s: 앱의 글 그대로이고 그 언어로 읽힌다', (locale, folder, words) => {
    const strings = readFileSync(new URL(`../../../../android/ui/src/commonMain/composeResources/${folder}/strings_connect_catalog.xml`, import.meta.url), 'utf8');
    expect(/<string name="connect_say">(.*)<\/string>/.exec(strings)?.[1]).toBe(words);
    // 한자만 남는 말은 화면 언어를 따른다.
    expect(languageOf(words.replace('%1$s', '예시 고속버스'), locale === 'zh-Hant' ? locale : null)).toBe(locale);
  });
});
