import { buildRealPhoneContext } from '@pickle/agent';
// 실제 전화의 서버 판정과 결과 글(명세 14 §8·§11). 순수 함수만 본다.
import { phoneResultLabel, phoneWhen, realPhoneResultText, realPhoneRows, type PhoneTerms } from '@pickle/protocol';
import { describe, expect, it } from 'vitest';
import { asksToWait, asksWho, canConfirm, cardAnswer, cardValues, canPress, fixWeekdays, koreaDate, parseValues, readBackText, spokenTerms, isCheckAck, offersAgree, asksOtherTimeOnly, refusesOnly, Confirmation, hasAnnounceMarker, hasMenuMarker, isClearYes, isHello, isTransfer, mergeProposed, realResult, offersCardTime } from '@pickle/core/phone/realRules.js';
import { asksForNumber, callbackWords } from '@pickle/core/phone/realRules.js';
import { realResultMessage, type RealResultInput } from '@pickle/core/phone/realPhoneResult.js';
import { checkRealPhoneCall, missingTermsQuestion, parseRealPhoneCall, unsayableText } from '@pickle/core/phone/realPhoneTools.js';

const book = { date: '2027-01-02', time: '15:00', timeTo: '17:00', people: 2 };
const ok = { date: '2027-01-02', time: '16:00', people: 2 };

describe('확정 허용 범위', () => {
  it.each([
    ['범위 안', ok, true],
    ['범위 밖 시각', { ...ok, time: '18:00' }, false],
    ['다른 날짜', { ...ok, date: '2027-01-03' }, false],
    ['다른 인원', { ...ok, people: 3 }, false],
    ['시각 없음', { date: '2027-01-02', people: 2 }, false],
    ['카드에 없는 값', { ...ok, name: '누구' }, false],
  ])('%s', (_name, values, expected) => expect(canConfirm('book', book, null, values)).toBe(expected));

  it('품목·시술은 카드의 값과 같아야 하고, 카드·되읽기·통화의 말에 들어간다', () => {
    const terms = parseRealPhoneCall({ kind: 'book', contact: '분식', purpose: '포장 예약', terms: { date: '2027-01-02', time: '15:00', items: '김밥 20줄 포장' } })!.terms;
    const full = { date: '2027-01-02', time: '15:00', items: '김밥 20줄 포장' };
    expect(cardValues('book', terms, null)).toEqual(full);
    expect(parseValues(full, '2026-12-30')).toEqual(full);
    expect([full, { ...full, items: '김밥 15줄 포장' }, { date: full.date, time: full.time }].map((v) => canConfirm('book', terms, null, v))).toEqual([true, false, false]);
    expect(canConfirm('book', book, null, { ...ok, items: '김밥' })).toBe(false);
    expect(realPhoneRows({ kind: 'book', purpose: '포장 예약', terms, existing: null, disclose: [] })[1]!.value).toBe('1월 2일 (토) 오후 3시 · 김밥 20줄 포장');
    expect(spokenTerms(terms)).toBe('1월 2일 토요일 오후 3시, 김밥 20줄 포장');
    expect(readBackText('book', full)).toBe('확인할게요. 1월 2일 토요일 오후 3시, 김밥 20줄 포장 예약 부탁드려요. 맞을까요?');
    expect(offersAgree('book', '15줄만 된다는데 괜찮을까요?', terms, null, { items: '김밥 15줄 포장' })).toBe(true);
    expect(mergeProposed(terms, { items: '김밥 15줄 포장' }).items).toBe('김밥 15줄 포장');
    // 날짜마다 시각이 달라도 품목은 하나다.
    expect(parseRealPhoneCall({ kind: 'book', contact: '미용실', purpose: '예약', terms: { items: '커트만', slots: [{ date: '2027-01-02', time: '15:00' }, { date: '2027-01-03', time: '16:00' }] } })!.terms.items).toBe('커트만');
  });

  it('품목을 목록으로 보내면 한 줄로 받는다', () => {
    const book = (items: unknown) => ({ kind: 'book', contact: '꽃집', purpose: '주문', terms: { date: '2027-01-09', time: '17:00', items } });
    expect(parseRealPhoneCall(book(['장미 20송이']))!.terms.items).toBe('장미 20송이');
    expect(parseRealPhoneCall(book(['커트', '', '염색']))!.terms.items).toBe('커트, 염색');
    expect(unsayableText(book(['장미', '비밀번호 1234']))).toContain('비밀번호는');
    expect([['장미', 20], ['가'.repeat(30), '나'.repeat(30)], { name: '장미' }].map((v) => parseRealPhoneCall(book(v)))).toEqual([null, null, null]);
  });

  it.each([
    [{ kind: 'order' }, 'kind', 'format'],
    [{ contact: '○○○' }, 'contact', 'format'],
    [{ purpose: '' }, 'purpose', 'missing'],
    [{ terms: { time: '3시' } }, 'terms.time', 'format'],
    [{ terms: { 'secret 010-0000-0000': 1 } }, 'terms.(unknown)', 'unknown_key'],
    [{ terms: { items: '가'.repeat(41) } }, 'terms.items', 'too_long'],
    [{ terms: { time: '15:00', anyTime: true } }, 'terms.anyTime', 'conflict'],
    [{ terms: { time: '15:00', timeTo: '14:00' } }, 'terms.timeTo', 'order'],
    [{ terms: { slots: [{ date: '2027-01-02', time: '3시' }] } }, 'terms.slots.time', 'format'],
    [{ existing: { people: 2 } }, 'existing.people', 'unknown_key'],
    [{ disclose: ['비밀번호 1234'] }, 'disclose', 'secret'],
  ])('%j 를 거절하면 칸과 까닭을 짚는다', (patch, field, why) => {
    expect(checkRealPhoneCall({ kind: 'book', contact: '분식', purpose: '포장 예약', ...patch })).toEqual({ bad: { field, why } });
  });

  it.each([
    ['어떤 시술이세요?', '커트만', '커트만이에요.'],
    ['시술은 뭐 하실 거예요?', '커트만', '커트만이에요.'],
    ['네, 메뉴는 어떤 걸로 하시겠어요?', '김밥 20줄 포장', '김밥 20줄 포장이에요.'],
    ['몇 개요?', '김밥 20줄 포장', '김밥 20줄 포장이에요.'],
    ['몇 줄이나 필요하세요?', '김밥 20줄 포장', '김밥 20줄 포장이에요.'],
    ['몇 개요?', '커트만', null],
    ['어떤 시술이세요?', undefined, null],
    ['커트 말고 어떤 시술이 더 있으세요?', '커트만', null],
  ])('「%s」 에 카드의 품목 %s 로 답한다', (heard, items, answer) => {
    expect(cardAnswer('book', { ...book, ...(items ? { items } : {}) }, null, null, heard)).toBe(answer);
  });

  it('취소는 지금 예약의 값과 같아야 한다', () => {
    const existing = { date: '2027-01-02', time: '15:00' };
    expect(canConfirm('cancel', {}, existing, existing)).toBe(true);
    expect(canConfirm('cancel', {}, existing, { date: '2027-01-02' })).toBe(false);
    expect(canConfirm('cancel', {}, null, existing)).toBe(false);
    expect(canConfirm('ask', book, null, ok)).toBe(false);
  });

  // [조건, 되는 시각, 안 되는 시각, 카드 글]
  it.each<[PhoneTerms, string, string | null, string]>([
    [{ times: ['14:00', '16:00'] }, '16:00', '15:00', '오후 2시 또는 오후 4시'],
    [{ timeFrom: '18:00' }, '19:00', '17:30', '오후 6시 이후'],
    [{ timeTo: '12:00' }, '11:30', '12:30', '오후 12시까지'],
    [{ time: '17:00', timeTo: '21:00' }, '19:00', '16:00', '오후 5시~오후 9시'],
    [{ anyTime: true }, '03:00', null, '시간 상관없음'],
  ])('%o: 카드의 글과 판정과 되읽기가 같은 값을 본다', (time, inside, outside, shown) => {
    const terms = { date: '2027-01-02', ...time };
    const rows = realPhoneRows({ kind: 'book', purpose: '예약', terms, existing: null, disclose: [] });
    expect(rows.find((r) => r.label === '확정해도 되는 것')!.value).toBe(`1월 2일 (토) ${shown}`);
    expect(canConfirm('book', terms, null, { date: '2027-01-02', time: inside })).toBe(true);
    expect(readBackText('book', { date: '2027-01-02', time: inside })).toContain(phoneWhen(undefined, inside));
    if (outside) expect(canConfirm('book', terms, null, { date: '2027-01-02', time: outside })).toBe(false);
    expect(mergeProposed(terms, { time: '10:00' })).toEqual({ date: '2027-01-02', time: '10:00' });
  });

  it('취소는 인원을 보지 않는다', () => {
    const existing = { date: '2027-01-02', time: '15:00' };
    expect(canConfirm('cancel', {}, existing, { ...existing, people: 4 })).toBe(true);
  });

  it('상대의 제안은 날짜 목록과 시각 범위를 대신한다', () => {
    expect(mergeProposed({ dates: ['2027-01-02'], time: '15:00', timeTo: '17:00', people: 2 }, { date: '2027-01-05', time: '19:00' })).toEqual({ date: '2027-01-05', time: '19:00', people: 2 });
  });
});

describe('확정의 조건(§8.3)', () => {
  const run = (replies: Array<Parameters<Confirmation['heard']>>) => {
    const c = new Confirmation();
    c.readBack(ok, 10);
    for (const [reply, at, waiting] of replies) c.heard(reply, at, waiting);
    return realResult('book', { outcome: 'done', agreed: 'yes' }, c.confirmed, '2026-12-23');
  };

  it('되읽기 뒤의 긍정만 확정이고 값은 되읽은 것이다', () => {
    expect(run([['yes', 11]])).toMatchObject({ agreed: 'yes', date: '2027-01-02', time: '16:00' });
    expect(run([['yes', 11], ['greeting', 12]])).toMatchObject({ agreed: 'yes' });
    expect(run([['hold', 11, true], ['yes', 12]])).toMatchObject({ agreed: 'yes' });
  });

  it.each([
    ['보류', [['hold', 11]]],
    ['되읽기 도중에 시작한 긍정', [['yes', 9]]],
    ['긍정 뒤의 다른 값', [['yes', 11], ['change', 12]]],
    ['긍정 뒤의 분류 실패', [['yes', 11], [null, 12]]],
    ['기다려 달라는 말이 아닌 보류 뒤의 긍정', [['hold', 11], ['yes', 12]]],
    ['흐린 답 뒤의 긍정', [['unclear', 11], ['yes', 12]]],
  ] as const)('%s 은 확정이 아니다', (_name, replies) => expect(run(replies as never).agreed).toBe('unclear'));

  it('되읽기 없는 done 은 확정이 아니다', () => {
    expect(realResult('book', { outcome: 'done', agreed: 'yes', date: '2027-01-02' }, null, '2026-12-23')).toEqual({ outcome: 'done', agreed: 'unclear' });
  });
});

describe('날짜와 요일', () => {
  const dateFrom = (date: string, today: string) => parseValues({ date }, today)!.date;

  it.each(['UTC', 'America/Los_Angeles'])('서버 시간대가 %s 여도 오늘과 요일은 한국 날짜로 정한다', (zone) => {
    const before = process.env.TZ;
    process.env.TZ = zone;
    try {
      // 한국 자정 앞뒤.
      expect([koreaDate(new Date('2026-12-31T14:59:59Z')), koreaDate(new Date('2026-12-31T15:00:00Z'))]).toEqual(['2026-12-31', '2027-01-01']);
      expect(spokenTerms({ date: '2027-01-03', time: '20:00', people: 4, name: '점검' })).toBe('1월 3일 일요일 오후 8시, 4명, 점검 이름으로');
      expect(readBackText('book', { date: '2027-01-03', time: '00:00' })).toContain('1월 3일 일요일 오전 12시');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('모델이 준 날짜의 해는 오늘부터 가장 가까운 앞날로 바꾼다', () => {
    // 연말 넘김.
    expect(dateFrom('2026-01-03', '2026-12-31')).toBe('2027-01-03');
    expect(dateFrom('2028-12-31', '2026-12-31')).toBe('2026-12-31');
    expect(dateFrom('2026-12-31', '2027-01-01')).toBe('2027-12-31');
    expect(dateFrom('2027-01-01', '2027-01-01')).toBe('2027-01-01');
    expect(dateFrom('2026-02-29', '2027-03-01')).toBe('2028-02-29');
    expect(dateFrom('2027-02-30', '2027-01-01')).toBe('2027-02-30');
    expect(realResult('ask', { outcome: 'done', answer: 'yes', date: '2026-01-03' }, null, '2026-12-31').date).toBe('2027-01-03');
  });

  it('말에 적은 요일과 해는 날짜에 맞춘다', () => {
    expect(fixWeekdays('1월 3일 토요일 괜찮을까요? 2026년 1월 3일(토)요.', '2026-12-31')).toBe('1월 3일 일요일 괜찮을까요? 2027년 1월 3일 일요일요.');
  });
});

describe('말의 표지와 번호 누르기', () => {
  it('안내 방송과 사람의 인사를 가린다', () => {
    expect(hasAnnounceMarker('예약은 1번을 눌러 주세요')).toBe(true);
    expect(isHello('네, 치과입니다.')).toBe(true);
    expect(isHello('네 그런데 무슨 일이세요 예약이 꽉 찼는데')).toBe(false);
  });

  it('긴 번호와 알리지 않기로 한 번호는 누르지 않는다', () => {
    expect(canPress({ digit: '1', run: '', all: '', withheld: null })).toBe(true);
    expect(canPress({ digit: '6', run: '12345', all: '12345', withheld: null })).toBe(false);
    expect(canPress({ digit: '8', run: '', all: '0101234567', withheld: '01012345678' })).toBe(false);
    expect(canPress({ digit: '12', run: '', all: '', withheld: null })).toBe(false);
  });
});

describe('결과 글(§11)', () => {
  const base: RealResultInput = { label: '치과', kind: 'book', status: 'completed', outcome: null, result: null, answered: true, connectedSeconds: 40, reservedMinutes: 5, greeted: true, openQuestion: false };
  const text = (p: Partial<RealResultInput>) => realResultMessage({ ...base, ...p }).text;

  it.each<[string, Partial<RealResultInput>, string]>([
    ['무응답', { status: 'no_answer' }, '치과 · 전화에 응답이 없었어요.'],
    ['없는 번호', { status: 'failed', outcome: 'wrong_number', answered: false }, '없는 번호예요. 번호를 확인해 주세요.'],
    ['연결 실패', { status: 'failed', answered: false }, '전화가 연결되지 않았어요. 잠시 뒤 다시 부탁해 주세요.'],
    ['말 없음', { result: { outcome: 'no_speech', agreed: 'unclear' } }, '치과 · 받았지만 말이 없어 용건을 말하지 않고 끊었어요.'],
    ['시간 끝', { result: { outcome: 'cut', agreed: 'unclear' }, connectedSeconds: 290 }, '통화가 5분을 넘어 끊었어요. 확정된 것으로 보지 말고 확인해 주세요.'],
    ['바로 끊음', { result: { outcome: 'cut', agreed: 'unclear' }, greeted: false }, '치과 · 상대가 바로 끊었어요.'],
    ['확정', { result: { outcome: 'done', agreed: 'yes', date: '2027-01-02', time: '16:00' } }, '치과 · 예약했다고 답했어요\n1월 2일 (토) 오후 4시'],
    ['확정 못 함', { result: { outcome: 'done', agreed: 'unclear' } }, '치과 · 확정은 못 했어요. 직접 확인해 주세요.'],
    ['전했는지 모름', { kind: 'tell', result: { outcome: 'done', agreed: 'unclear' } }, '치과 · 전했는지 확인하지 못했어요. 직접 확인해 주세요.'],
    ['물은 답', { kind: 'ask', result: { outcome: 'done', agreed: 'unclear', answer: 'yes', date: '2027-01-02', time: '16:00', price: 150000 } }, '치과 · 답을 들었어요\n상대 답: 그렇대요 · 1월 2일 오후 4시 · 150,000원'],
    ['안 된다는 답', { kind: 'ask', result: { outcome: 'not_done', agreed: 'unclear', answer: 'no' } }, '치과 · 답을 들었어요\n상대 답: 아니래요'],
    [
      '물은 답은 상대가 한 말로',
      {
        kind: 'ask',
        result: { outcome: 'done', agreed: 'unclear', answer: 'yes', time: '21:00' },
        said: [
          { speaker: 'other', text: '네 치과입니다' },
          { speaker: 'pickle', text: '안녕하세요. 통화 내용은 글로 남아요.' },
          { speaker: 'pickle', text: '일요일에도 여나요?' },
          { speaker: 'other', text: '잠시만요' },
          { speaker: 'other', text: '네 일요일에도 열어요 오전 11시부터 저녁 9시까지예요.' },
          { speaker: 'other', text: '네 들어가세요' },
        ],
      },
      '치과 · 답을 들었어요\n상대: 「네 일요일에도 열어요 오전 11시부터 저녁 9시까지예요.」',
    ],
    [
      '맞장구만 한 말은 내용 있는 답에서 뺀다',
      {
        kind: 'ask',
        result: { outcome: 'done', agreed: 'unclear', answer: 'yes' },
        said: [
          { speaker: 'pickle', text: '통화 내용은 글로 남아요.' },
          { speaker: 'other', text: '토요일은 두 시까지 해요.' },
          { speaker: 'other', text: '네 맞아요' },
          { speaker: 'other', text: '네, 네 맞습니다.' },
        ],
      },
      '치과 · 답을 들었어요\n상대: 「토요일은 두 시까지 해요.」',
    ],
    ['분명한 거절', { result: { outcome: 'not_done', agreed: 'no' } }, '치과 · 그날은 예약이 안 된다고 했어요.'],
    ['상대가 거절하고 끊음', { result: { outcome: 'not_done', agreed: 'no', endedBy: 'other', heard: '그날은 안 돼요' } }, '치과 · 그날은 예약이 안 된다고 했어요\n상대: 「그날은 안 돼요」'],
    ['답 못 들음', { kind: 'ask', result: { outcome: 'not_done', agreed: 'unclear', answer: 'unclear' } }, '치과 · 답을 못 들었어요. 직접 확인해 주세요.'],
    ['전하지 못함', { kind: 'tell', result: { outcome: 'not_done', agreed: 'unclear' } }, '치과 · 전했는지 확인하지 못했어요. 직접 확인해 주세요.'],
    ['묻다가 끊김', { kind: 'ask', result: { outcome: 'cut', agreed: 'unclear' } }, '전화가 중간에 끊겼어요. 답을 다 못 들었을 수 있으니 확인해 주세요.'],
    ['전하다가 끊김', { kind: 'tell', status: 'failed' }, '전화가 중간에 끊겼어요. 전해지지 않았을 수 있으니 확인해 주세요.'],
  ])('%s', (_name, input, expected) => expect(text(input)).toBe(expected));

  it('묻는 전화의 날짜·시각은 형식이 맞는 것만 싣는다', () => {
    expect(realResult('ask', { outcome: 'done', answer: 'yes', date: '2027-01-02', time: '4시' }, null, '2026-12-23')).toEqual({ outcome: 'done', agreed: 'unclear', answer: 'yes', date: '2027-01-02' });
    expect(realResult('book', { outcome: 'done', date: '2027-01-02' }, null, '2026-12-23')).toEqual({ outcome: 'done', agreed: 'unclear' });
  });

  it('남겨 달라는 번호를 말했는지와 답을 못 들은 것을 적는다', () => {
    const result = { outcome: 'done' as const, agreed: 'yes' as const, date: '2027-01-02', time: '19:00' };
    expect(text({ result: { ...result, numberLeft: false } }).split('\n').at(-1)).toBe('번호는 남기지 않았어요.');
    expect(text({ result: { ...result, numberLeft: true } }).split('\n').at(-1)).toBe('번호를 남겼어요.');
    expect(text({ kind: 'cancel', result: { outcome: 'not_done', agreed: 'unclear', unanswered: true } })).toBe('치과 · 답을 못 들었어요. 직접 확인해 주세요.');
    expect(realPhoneRows({ kind: 'book', purpose: '저녁 예약', terms: {}, existing: null, disclose: [], leaveNumber: true }).at(-1)).toEqual({ label: '알려 줄 것', value: '내 번호(「내 번호를 알려 줘도 돼요」를 켜면 남겨요)', ours: true });
  });

  it('이력 줄에는 상태만 남는다', () => {
    expect(realResultMessage({ ...base, status: 'declined' }).record).toBe('[기록] 전화 대행 · 치과 · 안 받음');
  });
});

describe('모델 없이 처리하는 말', () => {
  it.each(['네', '여보세요?', '네, 바른치과입니다', '안녕하세요 행복한 미용실이에요', '감사합니다. 말씀하세요'])('「%s」 는 인사다', (t) => expect(isHello(t)).toBe(true));
  it.each(['저희는 그런 전화 안 받는 곳입니다', '지금은 곤란한 상황입니다', '오늘은 쉬는 날이에요', '연결이 되지 않아 소리샘입니다', '휴무입니다', '4시는 괜찮으세요'])('「%s」 는 인사가 아니다', (t) => expect(isHello(t)).toBe(false));
  it('전화한 곳의 이름을 대면 인사다', () => {
    expect(isHello('네 한양 곰탕입니다', '한양곰탕')).toBe(true);
    expect(isHello('네 한양 곰탕입니다')).toBe(false);
  });

  it('바꿔 주기·기다림·누구인지 묻기는 말 전체가 그 뜻일 때만이다', () => {
    expect([isTransfer('사장님 바꿔 드릴게요'), asksToWait('네, 잠시만요'), asksWho('실례지만 누구세요?')]).toEqual([true, true, true]);
    expect([isTransfer('4시로 바꿔 드릴까요?'), asksToWait('4시는 괜찮으시죠? 잠시만요'), asksWho('누구 이름으로 4시에 하세요?')]).toEqual([false, false, false]);
  });
});

describe('이어 누른 번호의 꼴', () => {
  const pressAll = (digits: string) => {
    let all = '';
    for (const [n, digit] of [...digits].entries()) {
      if (!canPress({ digit, run: all.slice(n - (n % 5)), all, withheld: null })) return false;
      all += digit;
    }
    return true;
  };

  it('주민등록번호·카드번호 꼴이 되는 마지막 자리는 누르지 않는다', () => {
    expect(pressAll('900101')).toBe(true);
    for (const seventh of ['1', '2', '3', '4']) expect(pressAll(`900101${seventh}`)).toBe(false);
    expect(pressAll('9013011')).toBe(true);
    expect(pressAll('4111111111111111')).toBe(false);
  });
});

describe('상대 이름이 든 인사', () => {
  it.each(['GS25 역삼-강남점', '카페 A&B', '김·이 법률', "Kim's", '홍길동(강남점)', 'A+ 학원', '24/7 병원', '#1 치과', 'Star Bakery', '1588', '본죽 🍜', '[a-z]*\\d+$^|', '아주아주 긴 이름을 가진 동네 사람들의 사랑방 같은 생선구이 전문점 본점'])('「%s」', (label) => {
    expect(isHello(`네 ${label}입니다`, label)).toBe(true);
    expect(isHello('네 다른 곳이 아니라 그런 전화 안 받아요', label)).toBe(false);
  });
  it('기호와 띄어쓰기가 달라도 같은 이름이다', () => {
    expect(isHello('네 카페 AB입니다', '카페 A&B')).toBe(true);
    expect(isHello('감사합니다 김이법률이에요', '김·이 법률')).toBe(true);
  });
});

describe('「그렇게 해요」', () => {
  const terms = { date: '2027-01-02', time: '15:00', timeTo: '17:00', people: 2 };
  it('예약·변경에서 때나 인원이 바뀔 때만 보인다', () => {
    expect(offersAgree('book', '6시도 될까요?', terms, null, { time: '18:00' })).toBe(true);
    expect(offersAgree('change', '3명도 될까요?', terms, null, { people: 3 })).toBe(true);
    expect(offersAgree('book', '4시로 할까요?', terms, null, { time: '16:00' })).toBe(false);
    expect(offersAgree('change', '그날 그대로 할까요?', { time: '18:00' }, { date: '2027-01-02' }, { date: '2027-01-02' })).toBe(false);
    for (const kind of ['ask', 'tell', 'cancel'] as const) expect(offersAgree(kind, '6시도 될까요?', terms, null, { time: '18:00' })).toBe(false);
  });
  it.each(['6시는 예약금 2만원이 필요해요', '6시로 하고 입금해 달래요', '계좌로 보내 달래요'])('돈 이야기 「%s」 에는 보이지 않는다', (q) => {
    expect(offersAgree('book', q, terms, null, { time: '18:00' })).toBe(false);
  });
});

describe('확인하겠다는 말', () => {
  it.each(['확인해 볼게요.', '네, 확인해 보고 말씀드릴게요.', '잠시만 기다려 주시겠어요?', '한번 여쭤볼게요.'])('「%s」', (t) => expect(isCheckAck(t)).toBe(true));
  it.each(['4시는 확인해 볼게요.', '4시는 어려우세요?', '예약 부탁드려요.'])('「%s」 는 아니다', (t) => expect(isCheckAck(t)).toBe(false));
});

describe('연락처를 물을 때의 안내', () => {
  const system = (myNumber: string | null) =>
    buildRealPhoneContext({ pickleName: '피클', ownerName: '민지', label: '치과', kind: 'book', purpose: '예약', terms: '', existing: '', disclose: [], today: '2027-01-01', lines: [], myNumber }).system;
  it('내 번호를 껐으면 이 번호로는 못 받는다고 하고, 다시 전화하겠다고 약속하지 않는다', () => {
    expect(system(null)).toContain('번호는 알려 드릴 수 없어요');
    expect(system(null)).not.toMatch(/걸려 온 번호|번호로 전화 주|다시 전화드릴게요/);
    expect(system('010-0000-0000')).toContain('010-0000-0000');
    expect(system('010-0000-0000')).not.toContain('번호는 알려 드릴 수 없어요');
  });
  it('번호를 켰든 껐든 이 번호는 못 받는다고 바로잡고, 알아보고 연락 준다면 언제 걸지 묻는다', () => {
    for (const s of [system(null), system('010-0000-0000')]) {
      expect(s).toContain('이 번호는 전화와 문자를 받지 못합니다');
      expect(s).toContain('언제쯤 다시 전화드리면 될까요?');
    }
  });
});

describe('확인 카드의 줄과 상대 이름', () => {
  const value = (rows: Array<{ label: string; value: string }>, label: string) => rows.find((r) => r.label === label)?.value;

  it('취소·변경 카드는 대상 예약과 확정할 것을 보이고, 여러 날짜는 앞이 먼저다', () => {
    const rows = (kind: 'cancel' | 'change' | 'book', terms: PhoneTerms) => realPhoneRows({ kind, purpose: '예약', terms, existing: kind === 'book' ? null : { date: '2026-12-26', time: '19:00' }, disclose: [] });
    expect(value(rows('cancel', {}), '확정해도 되는 것')).toBe('예약 취소');
    expect(value(rows('cancel', {}), '취소할 예약')).toContain('7시');
    expect(value(rows('change', { time: '20:00' }), '지금 예약')).toContain('7시');
    expect(value(rows('book', { dates: ['2026-12-26', '2026-12-27'], times: ['19:00', '20:00'] }), '확정해도 되는 것')).toMatch(/26일.*먼저, 안 되면 .*27일/);
    expect(missingTermsQuestion({ kind: 'change', terms: {}, existing: { date: '2026-12-26', time: '19:00' } })).toContain('어떻게 바꿀');
  });

  it('상대 이름에서 번호를 빼고 자리표시자·짝 없는 괄호는 받지 않는다', () => {
    const label = (contact: string) => parseRealPhoneCall({ kind: 'ask', contact, purpose: '문의' })?.label;
    expect(label('바른식당 (02-0000-0000)')).toBe('바른식당');
    expect(label('02-0000-0000 바른식당')).toBe('바른식당');
    expect(label('바른식당(본점)')).toBe('바른식당(본점)');
    for (const bad of ['바른식당 ○○○)', '○○치과', '바른식당)', '(02-0000-0000)']) expect(label(bad)).toBeUndefined();
  });
});

describe('고를 것이 없는 「다른 때로 할까요」', () => {
  const REFUSED = '그날은 자리가 마감됐어요.';
  const ask = '다른 날짜나 시간으로 다시 잡을까요?';
  it.each([
    ['가게가 안 된다고만 했다', 'book', ask, null, REFUSED, true],
    ['카드의 조건을 그대로 담았다', 'book', ask, { date: '2027-01-02', time: '15:00' }, REFUSED, true],
    ['가게가 때를 집어 냈다', 'book', ask, { time: '15:30' }, REFUSED, false],
    ['물음에 때가 있다', 'book', '3시는 안 되는데 다른 시간 말고 4시로 잡을까요?', null, REFUSED, false],
    ['가게가 언제가 좋은지 물었다', 'book', ask, null, '그날은 어려운데 언제가 좋으세요?', false],
    ['예약금', 'book', '예약금이 있어야 한대요. 다른 날로 다시 잡을까요?', null, REFUSED, false],
    ['때가 아닌 것', 'book', '창가 자리가 없다는데 그냥 잡을까요?', null, '창가는 없어요', false],
    ['묻기 전화', 'ask', ask, null, REFUSED, false],
  ] as const)('%s', (_, kind, question, proposed, heard, expected) => {
    expect(asksOtherTimeOnly(kind, question, { date: '2027-01-02', time: '15:00' }, proposed, heard)).toBe(expected);
  });
});

describe('안 된다고만 한 답', () => {
  it.each([
    ['죄송해요. 다른 시간도 예약이 어려워요.', true],
    ['다른 때도 없어요', true],
    ['그것도 안 돼요', true],
    ['가능한 시간이 없어요', true],
    ['그날은 어렵고 5시는 돼요', false],
    ['이번 주는 꽉 찼고 다음 주는 가능해요', false],
    ['점심은 힘든데 저녁은 괜찮아요', false],
    ['그 시간밖에 안 돼요', false],
    ['없는데, 저녁은 어떠세요?', false],
    ['예약금 없이는 안 돼요', false],
  ])('%s', (heard, expected) => expect(refusesOnly(heard)).toBe(expected));
});

describe('용건 밖의 것', () => {
  const system = buildRealPhoneContext({ pickleName: '피클', ownerName: '민지', label: '치과', kind: 'ask', purpose: '토요일 진료 시간', terms: '', existing: '', disclose: [], myNumber: null, today: '2027-01-01', lines: [] }).system;
  it('묻지 않고, 답을 다 들으면 끝내라고 알린다', () => {
    expect(system).toContain('용건에 없는 것은 묻지 않습니다');
    expect(system).toContain('답을 다 들었으면');
  });
  it('가게가 안 된다고만 하면 주인이 아니라 가게에 다른 시간을 묻게 한다', () => {
    expect(system).toContain('가게가 안 된다고만 하면');
  });
});

describe('날짜마다 다른 시각', () => {
  const terms = parseRealPhoneCall({ kind: 'book', contact: '식당', purpose: '식당 예약', terms: { people: 6, slots: [{ date: '2027-01-05', times: ['19:00', '20:00'] }, { date: '2027-01-06', time: '19:00' }] } })!.terms;

  it('허락한 날짜와 시각의 짝만 확정한다', () => {
    const can = (date: string, time: string) => canConfirm('book', terms, null, { date, time, people: 6 });
    expect([can('2027-01-05', '19:00'), can('2027-01-05', '20:00'), can('2027-01-06', '19:00'), can('2027-01-06', '20:00')]).toEqual([true, true, true, false]);
  });

  it('카드와 통화의 말에 날짜마다 시각을 적고, 답을 받으면 그 날의 시각이 남는다', () => {
    const rows = realPhoneRows({ kind: 'book', purpose: '식당 예약', terms, existing: null, disclose: [] });
    expect(rows.find((r) => r.label === '확정해도 되는 것')!.value).toBe('1월 5일 (화) 오후 7시 또는 오후 8시 먼저, 안 되면 1월 6일 (수) 오후 7시 · 6명');
    expect(spokenTerms(terms)).toBe('1월 5일 화요일 오후 7시 또는 오후 8시, 안 되면 1월 6일 수요일 오후 7시, 6명');
    expect(mergeProposed(terms, { date: '2027-01-06' })).toEqual({ date: '2027-01-06', time: '19:00', people: 6 });
  });
});

describe('결과 글', () => {
  const done = (o: Partial<RealResultInput>) =>
    realResultMessage({ label: '식당', kind: 'book', status: 'completed', outcome: 'done', result: null, answered: true, connectedSeconds: 30, reservedMinutes: 5, greeted: true, openQuestion: false, ...o }).text;

  it('전해 달라는 말이 음성 사서함에 닿으면 전하지 못했다고 적는다', () => {
    const result = { outcome: 'voicemail', agreed: 'unclear' } as const;
    expect(done({ kind: 'tell', result })).toContain('말을 전하지 못했어요');
    expect(realPhoneResultText('tell', result)).toContain('전하지 못했어요');
  });

  it('확정한 예약에는 인원과 이름을 적는다', () => {
    const result = { outcome: 'done', agreed: 'yes', date: '2027-01-05', time: '19:00' } as const;
    expect(done({ result, terms: { people: 6, name: '민지' } })).toBe('식당 · 예약했다고 답했어요\n1월 5일 (화) 오후 7시 · 6명 · 민지 이름으로');
  });

  it('답을 못 받고 끊은 통화는 목록에도 그렇게 적는다', () => {
    const label = (kind: 'ask' | 'tell' | 'book') => phoneResultLabel({ kind, status: 'completed', answered: true, result: { outcome: 'not_done', agreed: 'unclear' } });
    expect([label('ask'), label('tell'), label('book')]).toEqual(['답 못 들음', '전달 확인 못 함', '확정 못 함']);
  });
});

describe('연락할 수 없는 번호의 결과 글', () => {
  const base: RealResultInput = { label: '치과', kind: 'book', status: 'completed', outcome: 'not_done', result: null, answered: true, connectedSeconds: 30, reservedMinutes: 5, greeted: true, openQuestion: false };
  const text = (p: Partial<RealResultInput>) => realResultMessage({ ...base, ...p }).text;

  it('번호를 물어 못 정한 예약은 그날이 안 된다고 쓰지 않는다', () => {
    const t = text({ result: { outcome: 'not_done', agreed: 'no', numberAsked: true } });
    expect(t).toContain('가게가 연락받을 번호를 물었어요');
    expect(t).not.toContain('안 된다');
  });

  it('다시 연락해 달라는 말은 어느 결과에도 붙는다', () => {
    expect(text({ result: { outcome: 'done', agreed: 'yes', callback: '내일 다시 전화 주세요' } })).toContain('상대: 「내일 다시 전화 주세요」');
  });

  it('확정 전에 상대가 끊으면 확정 안 됨이 보인다', () => {
    expect(text({ outcome: 'cut', result: { outcome: 'cut', agreed: 'unclear', endedBy: 'other' } })).toContain('확정 안 됨');
    expect(text({ outcome: 'cut', result: { outcome: 'cut', agreed: 'unclear' } })).toContain('확정된 것으로 보지 말고');
  });

  it('직접 적어 준 사람이 안 받으면 직접 연락하라고 한다', () => {
    const said = '전하지 못했어요. 직접 연락해 주세요.';
    expect(text({ kind: 'tell', status: 'no_answer', outcome: null, personal: true })).toContain(said);
    expect(text({ kind: 'tell', status: 'no_answer', outcome: null })).not.toContain(said);
  });

  it.each([
    ['다시 전화 주세요', true],
    ['이따 연락 좀 부탁드려요', true],
    ['전화해 주셔서 감사합니다', false],
    ['제가 알아보고 연락 줄게요', false],
    ['문자 주세요', false],
  ])('%s', (heard, asks) => expect(!!callbackWords([{ speaker: 'other', text: heard }])).toBe(asks));

  it.each([
    ['연락처 좀 남겨 주세요', true],
    ['전화번호가 어떻게 되세요', true],
    ['예약 번호 알려 드릴게요', false],
  ])('%s', (heard, asks) => expect(asksForNumber(heard)).toBe(asks));

  it('분류 모델이 고른 줄도 넣되, 상대가 연락하겠다는 말은 넣지 않는다', () => {
    const said = ['퇴근하고 전화하라고 전해 줘', '바뀌면 지금 거신 번호로 전화드릴게요'].map((text) => ({ speaker: 'other', text }));
    expect(callbackWords(said, [1, 2])).toBe('퇴근하고 전화하라고 전해 줘');
  });
});

describe('카드의 때를 대고 물은 차례', () => {
  const values = { date: '2027-01-02', time: '19:00', people: 2 };

  it.each([
    [['혹시 오후 7시에 자리가 있을까요?']],
    [['1월 2일 저녁 일곱 시에 두 명 예약하고 싶어서 전화드렸어요.']],
    [['1월 2일 저녁 7시에 2명 자리가 가능한지 여쭤보려고 전화드렸어요.']],
    [['1월 2일 저녁에 2명 예약 부탁드려요.', '7시쯤 괜찮을까요?']],
  ])('%j 는 맞다', (turn) => expect(offersCardTime(turn, values)).toBe(true));

  it.each([
    [['저녁 자리가 있을까요?']],
    [['7시나 8시에 가능할까요?']],
    [['오전 7시에 가능할까요?']],
    [['7시 반에 가능할까요?']],
    [['1월 3일 7시에 가능할까요?']],
    [['7시에 세 명 가능할까요?']],
    [['7시 이후로 가능할까요?']],
    [['7시 예약으로 알고 있겠습니다.']],
  ])('%j 는 아니다', (turn) => expect(offersCardTime(turn, values)).toBe(false));
});

describe('다른 나라말의 안내·인사·가능 여부', () => {
  it.each(['Press 1 for reservations', 'Please leave a message after the beep', '予約は1を押してください', 'ピーという音の後にメッセージをどうぞ', '訂位請按1', '請在嗶聲後留言', 'Rezervasyon için 1\'e basın', 'Sinyal sesinden sonra mesaj bırakın'])('「%s」 는 누르라는 말·녹음 안내다', (text) => {
    expect(hasMenuMarker(text)).toBe(true);
  });

  it.each(['The person you are calling is not available', 'Your call has been forwarded to voicemail', 'おかけになった電話は、現在出ることができません', '您撥的電話無人接聽', 'Aradığınız kişiye şu anda ulaşılamıyor'])('「%s」 는 안내 방송이다', (text) => {
    expect(hasAnnounceMarker(text)).toBe(true);
  });

  it.each(['Hello?', 'Yes, hello', 'Good afternoon', 'もしもし', 'はい、お電話ありがとうございます', '喂，你好', 'Alo, buyurun', 'Merhaba'])('「%s」 는 인사다', (text) => {
    expect(isHello(text)).toBe(true);
  });

  it.each(['Yes, that works', 'Sure, that is fine', 'はい、大丈夫です', '可以的', '好的，沒問題', 'Evet, uygun', 'Tamam, olur'])('「%s」 는 분명한 된다는 답이다', (text) => {
    expect(isClearYes(text)).toBe(true);
  });

  it.each(['Yes, but not at that time', 'はい、ただ満席です', '可以，但是要等', 'Evet ama dolu', 'Hello, how much is it?'])('「%s」 는 인사도 분명한 답도 아니다', (text) => {
    expect(isClearYes(text)).toBe(false);
    expect(isHello(text)).toBe(false);
    expect(hasAnnounceMarker(text)).toBe(false);
  });
});

describe('통화 언어를 고른 전화', () => {
  it('부탁의 언어를 조건에 담고 카드에 통화 언어와 그 말의 용건을 보인다', () => {
    const checked = checkRealPhoneCall({ kind: 'ask', contact: '치과', purpose: '영업 시간 묻기', language: 'en' });
    expect('call' in checked && checked.call.terms).toEqual({ language: 'en' });
    const rows = realPhoneRows({ kind: 'ask', purpose: '영업 시간 묻기', terms: { language: 'en', spoken: 'Asking opening hours' }, existing: null, disclose: [], leaveNumber: false });
    expect(rows).toContainEqual({ label: '통화 언어', value: 'English', ours: true });
    expect(rows).toContainEqual({ label: '통화에서 할 말', value: 'Asking opening hours' });
  });

  it('고르지 않았거나 한국어면 담지 않는다', () => {
    const checked = checkRealPhoneCall({ kind: 'ask', contact: '치과', purpose: '영업 시간 묻기', language: 'ko' });
    expect('call' in checked && checked.call.terms).toEqual({});
  });
});
