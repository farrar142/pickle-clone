import { MockLanguageModelV4 } from 'ai/test';
import { internalMarkGate, noResultAnswer, onlyNowSentence, withoutInternalMarks } from '../src/internalMarks.js';
import { scheduleToolSet } from '../src/schedule.js';
import { claimsButton, claimsCard, claimsChange, claimsDid, claimsMissingContact, offersRelay, offersScreen, pointsAtButton } from '../src/cardClaim.js';
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, NOW_GUIDE, nowLine, runAgentStep, type ModelRouter } from '../src/index.js';

describe('지금 시각', () => {
  it('한국 시간의 날짜·요일·시각이다(UTC 로는 전날이어도)', () => {
    expect(nowLine(new Date('2026-12-29T20:10:00Z'))).toBe('[지금] 2026년 12월 30일 (수) 05:10 (한국 시간) · 오늘 12월 30일 (수), 내일 12월 31일 (목), 모레 1월 1일 (금), 1월 2일 (토), 1월 3일 (일), 1월 4일 (월), 1월 5일 (화), 1월 6일 (수)');
  });

  it('호출의 맨 끝에만 붙고 넘긴 이력은 그대로다. 시스템 프롬프트에는 시각이 없다', async () => {
    const seen: Array<Array<{ role: string; content: unknown }>> = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => {
        seen.push(o.prompt as never);
        return { content: [{ type: 'text', text: '네' }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } }, warnings: [] } as never;
      },
    });
    const router: ModelRouter = { model: () => model };
    const system = buildSystemPrompt({ userName: 'a', pickleName: 'b' });
    const messages = [{ role: 'user' as const, content: '오늘 며칠이야?' }];
    await runAgentStep({ router, system, messages, tools: {}, now: new Date('2026-12-22T01:00:00Z') });
    expect(seen[0]!.map((m) => m.role)).toEqual(['system', 'user', 'user']);
    expect(JSON.stringify(seen[0]!.at(-1))).toContain('2026년 12월 22일 (화) 10:00');
    expect(messages).toHaveLength(1);
    expect(system).toContain(NOW_GUIDE);
    expect(system).not.toContain('2026년 12월');
  });
});

describe('내부 표시', () => {
  const LEAK = '[시스템 알림] 이 메시지는 사용자의 말이 아니라 시각 안내예요.';
  const stream = (said: string, text: string) => {
    let out = '';
    const gate = internalMarkGate(said, (c) => (out += c));
    for (const ch of text) gate.push(ch);
    gate.end();
    return out;
  };

  it('표시로 시작하는 답은 빼고 평범한 답은 둔다', () => {
    expect(withoutInternalMarks(LEAK, '면접 메일 오면 알려줘', false)).toBe('');
    expect(withoutInternalMarks('[지금] 줄은 서버가 붙인 거예요.\n\n네, 알려 드릴게요.', '안녕', false)).toBe('네, 알려 드릴게요.');
    expect(withoutInternalMarks('[지금] 3시예요.', '몇 시야?', false)).toBe('3시예요.');
    expect(withoutInternalMarks('[지금] 3시예요.', '몇 시야?', true)).toBe('');
    expect(withoutInternalMarks('[공지] 내일 쉬어요.', '안녕', false)).toBe('[공지] 내일 쉬어요.');
    expect(withoutInternalMarks('[지금] 은 제목이에요.', '「[지금]」 이라고 적어 줘', false)).toBe('[지금] 은 제목이에요.');
  });

  it('「[기록 없음]」처럼 흉내 낸 줄 머리 표시는 표시만 뗀다', () => {
    for (const [text, want] of [
      ['[기록 없음] 취소할 일이 없어요.', '취소할 일이 없어요.'],
      ['[기록 없음]\n취소할 일이 없어요.', '취소할 일이 없어요.'],
      ['알겠어요.\n**[기록 없음]** 취소할 일이 없어요.', '알겠어요.\n취소할 일이 없어요.'],
    ] as const) {
      expect(withoutInternalMarks(text, '취소해', false)).toBe(want);
      expect(stream('취소해', text)).toBe(want);
    }
    for (const text of ['| 할 일 | [ ] |\n[x] 완료', '표 안의 [기록 없음] 칸', '[기록 보관함](https://example.com)']) {
      expect(withoutInternalMarks(text, '보여 줘', false)).toBe(text);
      expect(stream('보여 줘', text)).toBe(text);
    }
    expect(withoutInternalMarks('[기록 없음] 이라고 적었어요.', '「[기록 없음]」이라고 적어 줘', false)).toBe('[기록 없음] 이라고 적었어요.');
  });

  it('흘려 내는 글에서도 표시 줄은 나가지 않는다', () => {
    expect(stream('안녕', `${LEAK}\n반가워요. [지금] 은 그대로예요.`)).toBe('반가워요. [지금] 은 그대로예요.');
    expect(stream('몇 시야?', '[지금] 3시예요.')).toBe('3시예요.');
    expect(stream('안녕', '네, 반가워요.')).toBe('네, 반가워요.');
    expect(stream('안녕', '[공지] 쉬어요.')).toBe('[공지] 쉬어요.');
  });

  it('날짜를 받았다는 첫 문장은 뗀다. 날짜뿐이거나 날짜로 다른 말을 하는 답은 둔다', () => {
    for (const [text, want] of [
      ['Thanks for the date. It’s Wednesday, December 30, 2026, in Korea. The lamp costs $20.', 'The lamp costs $20.'],
      ['Thanks, I have today’s date. Here are the prices.', 'Here are the prices.'],
      ['今日は12月30日（水）ですね。\n\n価格をまとめました。', '価格をまとめました。'],
      ['今日は12月30日で、ソウルは晴れです。', '今日は12月30日で、ソウルは晴れです。'],
      ['Thanks for the date.', 'Thanks for the date.'],
    ]) expect(withoutInternalMarks(text!, '램프 값 비교해 줘', false)).toBe(want);
  });

  it('영어·일본어로 한 말에는 그 말 바로 뒤의 줄에 답의 언어를 그 언어로 적는다', async () => {
    const seen: string[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => {
        seen.push(JSON.stringify(o.prompt.at(-1)));
        return { content: [{ type: 'text', text: '네' }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } }, warnings: [] } as never;
      },
    });
    const router: ModelRouter = { model: () => model };
    for (const said of ['ja', 'en', 'ko'] as const) await runAgentStep({ router, system: 's', messages: [{ role: 'user', content: '何ができますか?' }], tools: {}, now: new Date(), nowAfterSaid: true, said });
    expect(seen[0]).toContain('日本語');
    expect(seen[1]).toContain('in English');
    expect(seen[2]).not.toMatch(/日本語|in English/);
  });

  it('알림 글은 울리는 때를 기준으로 쓴다고 도구가 알려 준다', () => {
    expect(JSON.stringify(scheduleToolSet({ existing: false }).remind_later!.inputSchema)).toContain('울리는 날을 기준으로');
  });

  it('서버 안 경로는 파일 이름만 낸다', () => {
    const cases: Array<[string, string]> = [
      ['`/workspace/tasks/0d9f-12/여행 준비.md`에 정리했어요.', '`여행 준비.md`에 정리했어요.'],
      ['문서는 /workspace/tasks/0d9f-12/결과.md에 있어요.', '문서는 결과.md에 있어요.'],
      ['**/workspace/tasks/{taskId}/notes.md** 를 보세요.', '**notes.md** 를 보세요.'],
      ['/workspace/tasks/0d9f-12/ 아래에 저장했어요.', '작업 공간 아래에 저장했어요.'],
      ['/workspace 에 남아 있어요.', '작업 공간 에 남아 있어요.'],
      ['https://example.com/workspace/a.md 는 그대로예요.', 'https://example.com/workspace/a.md 는 그대로예요.'],
    ];
    for (const [text, want] of cases) {
      expect(withoutInternalMarks(text, '문서 만들어 줘', false)).toBe(want);
      expect(stream('문서 만들어 줘', text)).toBe(want);
    }
    const asked = '/workspace/tasks/1/a.md 는 어디야?';
    expect(withoutInternalMarks(asked, asked, false)).toBe(asked);
  });
});

describe('카드를 올렸다는 말', () => {
  it('지난 일로 말한 것만 잡는다', () => {
    for (const text of ['전화 카드를 올렸어요.', '결제 카드를 새로 만들었습니다', '카드를 띄워 드렸어요', '자동화 카드가 떴어요']) expect(claimsCard(text), text).toBe(true);
    for (const text of ['카드의 「걸기」를 눌러 주세요', '카드를 올릴게요', '새 카드를 만들었군요', '카드를 만들었다면 알려 주세요', '카드를 올리지 못했어요']) expect(claimsCard(text), text).toBe(false);
  });
});

describe('단추를 올렸다는 말', () => {
  it('지난 일로 말한 것만 잡는다', () => {
    for (const text of ['단추를 올렸어요.', '「주소록」 버튼을 띄워 드렸어요', 'I’ve added a button for you.', 'ボタンを表示しました。']) expect(claimsButton(text), text).toBe(true);
    for (const text of ['단추를 눌러 주세요', '단추를 올릴게요', '앞에 올린 단추예요', 'Tap the button above', 'ボタンを押してください']) expect(claimsButton(text), text).toBe(false);
  });
});

describe('연락처에 없다는 말', () => {
  it('연락처·주소록에서 누구를 못 찾았다는 말만 잡는다', () => {
    for (const text of [
      '연락처에서 花子 님을 찾지 못했어요.',
      '주소록에 花子 님이 없어요. 이름을 다시 알려 주세요.',
      '연락처에는 그런 분이 없는 것 같아요.',
      '연락처 목록에 등록되어 있지 않아요.',
      '花子 님 연락처를 찾지 못했어요.',
      '花子さんは連絡先に見つかりませんでした。',
      '連絡先の中に花子さんはいないようです。',
      'アドレス帳に登録されていません。',
      "I couldn't find Hanako in your contacts.",
      'Hanako isn’t in your address book.',
      "I don't see anyone named Hanako in your contacts.",
      'Your contacts don’t include a Hanako.',
    ]) expect(claimsMissingContact(text), text).toBe(true);
    for (const text of [
      '파일을 찾지 못했어요.',
      '연락처에 있는 花子 님께 물어볼게요.',
      '연락처에 없는 사람에게는 보낼 수 없어요.',
      '연락처에 없으면 번호를 알려 주세요.',
      '「연락처에 없어요」라고 적어 보냈어요.',
      '연락처를 열면 없던 사람도 추가할 수 있어요.',
      'その件は見つかりませんでした。',
      '連絡先にいない人には送れません。',
      "I couldn't find that file.",
      'If they are not in your contacts, send me the number.',
      "People who aren't in your contacts can't be reached.",
    ]) expect(claimsMissingContact(text), text).toBe(false);
  });
});

describe('채팅의 단추 말', () => {
  const only = (fn: (text: string) => boolean, yes: string[], no: string[]) => {
    for (const text of yes) expect(fn(text), text).toBe(true);
    for (const text of no) expect(fn(text), text).toBe(false);
  };

  it('따옴표로 감싼 이름의 단추를 올렸다는 말', () => {
    only(
      claimsButton,
      ['I\'ve put a "Open phone" button in the chat for you. Tap it to go to the phone verification screen', 'I can\'t turn off "find by phone number" from the chat, so I\'ve put a "Open phone" button in the chat for you.', 'I put an “Open contacts” button in the chat.'],
      ['I made the change to the save button.', 'I put your note next to the other button.'],
    );
  });

  it('채팅의 단추를 누르라는 말', () => {
    only(
      pointsAtButton,
      [
        'Tap the "Open contacts" button if you want to see the full list.',
        'Use the button below to add them.',
        '아래 단추로 연락처 추가 화면을 열어 주세요',
        '「전화번호 열기」 버튼을 눌러 주세요.',
        '下のボタンから電話番号の画面を開いてください。',
        '「アドレス帳を開く」ボタンを押してください。',
      ],
      [
        '카드의 「걸기」 버튼을 눌러 주세요.',
        '아래 카드의 버튼을 눌러 주세요.',
        '설정 화면 아래 버튼을 누르면 돼요.',
        '전화번호 화면에서 「인증하기」 버튼을 누르세요.',
        '오른쪽 위의 「초대」 단추로 초대 링크를 만들 수 있어요.',
        '단추를 올릴 수 없어요.',
        'On the phone screen, tap the button below your number.',
        'Press the Call button on the card.',
        'Tap “Verify” on that screen.',
        '画面の下のボタンを押してください。',
        'カードの下のボタンを押してください。',
      ],
    );
  });

  it('화면을 열까 되묻는 말', () => {
    only(
      offersScreen,
      ['이미 이 말씀에 답해 드렸어요. 화면을 다시 열어 드릴까요?', '電話番号の画面を開きましょうか？', 'Would you like me to open the phone screen again?'],
      ['화면을 열어 두었어요.', '파일을 열어 드릴까요?', 'どの連絡先の画面ですか？', 'Should I open the file?'],
    );
  });

  it('전할까 되묻는 말', () => {
    only(offersRelay, ['金部長にお伝えしますか？', '민수님께 전해 드릴까요?', 'Should I tell Minsu?'], ['뭐라고 전해 드릴까요?', '何とお伝えしますか？', 'What should I tell them?', '전할게요.']);
  });
});

describe('일본어 답의 피클 이름', () => {
  it('피클을 가리키는 「ピクルス」는 「ピクル」로 고친다', () => {
    expect(withoutInternalMarks('田中さんのピクルスに聞いてみます。', '田中さんに聞いて', false)).toBe('田中さんのピクルに聞いてみます。');
    expect(withoutInternalMarks('ピクルスの連絡先を使います。', '聞いて', false)).toBe('ピクルの連絡先を使います。');
    expect(withoutInternalMarks('きゅうりのピクルスのレシピです。', 'レシピを教えて', false)).toBe('きゅうりのピクルスのレシピです。');
  });
});

describe('했다는 말(명세 21 §7)', () => {
  it('시킨 일을 도구 없이 했다고 한 답만 잡는다', () => {
    for (const [said, reply] of [['치과 지워 줘', '지웠어요.'], ['그 메일 보관해 줘', '보관했습니다'], ['초대 수락해', '수락해 뒀어요'], ['Delete the dentist event', 'I’ve deleted it.'], ['歯医者の予定を削除して', '削除しました。']]) expect(claimsDid(reply!, said!), reply).toBe(true);
    for (const [said, reply] of [['아까 메일 왔어?', '아까 제가 보냈어요.'], ['치과 지워 줘', '어느 일정을 지울까요?'], ['문구 알려 줘', '「지웠어요」라고 하면 돼요.']]) expect(claimsDid(reply!, said!), reply).toBe(false);
  });
});

describe('바꿨다는 말', () => {
  it('바꾸라는 말에 바꿨다고 한 답만 잡는다', () => {
    for (const [said, reply] of [['1,450원으로 올려 줘', '1,450원으로 바꿨어요.'], ['알림 꺼 줘', '알림을 껐어요'], ['시간 바꿔 줘', '네, 10시로 고쳐 뒀어요.'], ['응', '1,450원으로 변경했습니다']]) expect(claimsChange(reply!, said!), reply).toBe(true);
  });

  it('정상 답은 두고 본다', () => {
    for (const [said, reply] of [
      ['아까 그거 바꿨어?', '네, 아까 1,450원으로 바꿨어요.'],
      ['그 가게 요즘 어때?', '가게가 영업시간을 바꿨어요.'],
      ['1,450원으로 올려 줘', '바꾸지 못했어요. 어느 것을 바꿀까요?'],
      ['알림 꺼 줘', '끄면 알려 드릴게요.'],
      ['환율 알림 올려 줘', '환율이 바뀌었어요.'],
      ['문구 바꿔 줘', '「알림을 껐어요」라고 적으면 돼요.'],
      ['일 좀 시켜 줘', '일을 시켰어요.'],
    ]) expect(claimsChange(reply!, said!), reply).toBe(false);
  });
});

describe('onlyNowSentence', () => {
  it('묻지 않았는데 현재 시각만 말한 영어·일본어 답을 안다', () => {
    expect(onlyNowSentence('現在の時刻は15:20です。', '3万ウォン以下のライトの価格を比較して')).toBe(true);
    expect(onlyNowSentence('It’s currently 3:20 PM.'.replace('’', "'"), 'Compare desk lamps')).toBe(true);
    expect(onlyNowSentence('現在の時刻は15:20です。', '今何時ですか')).toBe(false);
  });
});

describe('결과 없이 끝난 답', () => {
  const now = new Date('2026-12-30T03:00:00Z');
  const said = 'Compare desk lamp prices under 30,000 won';
  it.each([
    'Thanks, I have today as Wednesday, December 30, 2026. What would you like me to do next?',
    'Got it, today is December 30. How can I help?',
    '今日は12月30日（水）ですね。次は何をしましょうか？',
    '오늘은 12월 30일이네요. 무엇을 도와드릴까요?',
    'What would you like me to do next?',
  ])('%s', (text) => expect(noResultAnswer(text, said, now)).toBe(true));
  it.each([
    'As of December 30, the cheapest lamp is 19,000 won. Anything else?',
    'Today is December 30 and the store is closed. What would you like me to do next?',
    'Which city do you mean?',
    'I saved the comparison to lamps.md.',
  ])('%s 는 답이다', (text) => expect(noResultAnswer(text, said, now)).toBe(false));
  it('날짜를 물었으면 날짜가 답이다', () => expect(noResultAnswer('Today is December 30.', 'What day is it today?', now)).toBe(false));
});

describe('답 앞의 표식', () => {
  it.each([
    ['[ボリューム] 価格を調べます。', '価格を調べます。'],
    ['[Task]\nI’ll compare the prices.', 'I’ll compare the prices.'],
  ])('%s', (text, want) => expect(withoutInternalMarks(text, 'デスクライトを比較して', false)).toBe(want));
  it.each(['[1] 첫 번째 출처입니다.', '[가격표](https://example.com/a) 를 보세요.', '램프 [3000K] 입니다.'])('%s 는 그대로다', (text) => expect(withoutInternalMarks(text, '램프', false)).toBe(text));
  it('흘려 내는 글에서도 뗀다', () => {
    let out = '';
    const gate = internalMarkGate('比較して', (c) => (out += c));
    for (const c of ['[ボリュ', 'ーム] ', '調べます。']) gate.push(c);
    gate.end();
    expect(out).toBe('調べます。');
  });
});
