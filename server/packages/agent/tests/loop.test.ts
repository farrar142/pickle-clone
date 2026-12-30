import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, cardTitle, cleanTitle, computerToolSet, COMPUTER_TOOL_NAMES, fallbackTitle, keywordTitle, runAgentStep, shorten, suggestTaskTitle, titleSource, toolResultMessage, type ModelRouter } from '../src/index.js';

const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } };
const modelWith = (content: unknown[], finish: 'stop' | 'tool-calls', seen: unknown[] = []) =>
  new MockLanguageModelV4({
    doGenerate: async (o) => {
      seen.push(o);
      return { content, finishReason: { unified: finish, raw: finish }, usage, warnings: [] } as never;
    },
  });
const routerOf = (main: MockLanguageModelV4, light = main): ModelRouter => ({ model: (r) => (r === 'main' ? main : light) });

describe('제목의 언어', () => {
  const titled = async (answers: string[], said: string) => {
    const seen: Array<{ prompt: Array<{ content: unknown }> }> = [];
    let n = 0;
    const light = new MockLanguageModelV4({
      doGenerate: async (o) => {
        seen.push(o as never);
        return { content: [{ type: 'text', text: answers[Math.min(n++, answers.length - 1)]! }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] } as never;
      },
    });
    return { title: await suggestTaskTitle(routerOf(modelWith([], 'stop'), light), titleSource([said], [])), system: String(seen[0]!.prompt[0]!.content) };
  };

  it('일본어로 맡긴 일에 한국어 제목이 오면 다시 묻고, 또 그러면 버린다', async () => {
    const said = '3万ウォン以下のデスクライトの価格を比較して';
    expect((await titled(['🔎 3만원 이하 데스크라이트 가격 비교', '🔎 デスクライトの価格比較'], said)).title).toBe('🔎 デスクライトの価格比較');
    expect((await titled(['🔎 3만원 이하 데스크라이트 가격 비교'], said)).title).toBe('');
    // 작은 모델은 안내의 예를 따라 쓴다: 예도 그 언어다.
    expect((await titled(['🔎 価格比較'], said)).system.split('\n').filter((l) => l.startsWith('예:')).join()).not.toMatch(/공휴일/);
  });

  it('맡긴 말에 있던 한글 이름은 제목에 남는다', async () => {
    expect((await titled(['📞 Call 김민지'], 'Call 김민지 about dinner')).title).toBe('📞 Call 김민지');
  });

  it('띄어 쓰지 않는 말도 대체 제목은 그 말에서 온다', () => {
    expect(keywordTitle('3万ウォン以下のデスクライトの価格を比較して', [])).toMatch(/^📄 3万ウォン以下のデスクライト.*…$/);
  });
});

describe('runAgentStep', () => {
  it('도구를 부르면 실행하지 않고 호출과 이력에 더할 메시지만 돌려준다', async () => {
    const seen: Array<{ tools?: Array<{ name: string }> }> = [];
    const m = modelWith(
      [{ type: 'text', text: '찾아볼게요.' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'browser_open', input: JSON.stringify({ url: 'https://search.naver.com/search.naver?query=a' }) }],
      'tool-calls',
      seen,
    );
    const r = await runAgentStep({ router: routerOf(m), system: 's', messages: [{ role: 'user', content: '찾아줘' }], tools: computerToolSet() });
    expect(r.text).toBe('찾아볼게요.');
    expect(r.calls).toEqual([{ id: 'c1', name: 'browser_open', input: { url: 'https://search.naver.com/search.naver?query=a' } }]);
    expect(r.responseMessages.at(-1)).toMatchObject({ role: 'assistant' });
    expect(seen[0]!.tools!.map((t) => t.name).sort()).toEqual([...COMPUTER_TOOL_NAMES].sort());
  });

  it('태그와 공백뿐인 답은 빈 답이고, 글이 있는 답은 그대로다', async () => {
    const answer = async (text: string) => (await runAgentStep({ router: routerOf(modelWith([{ type: 'text', text }], 'stop')), system: 's', messages: [{ role: 'user', content: 'x' }], tools: {} })).text;
    for (const text of ['<br>', ' <br/>\n<br /> ', '<p></p>', '<p>&nbsp;</p>']) expect(await answer(text)).toBe('');
    for (const text of ['예약했어요.<br>', '<p>네</p>', '<https://example.com>']) expect(await answer(text)).toBe(text);
  });

  it('도구 없이 끝나면 호출이 비어 있다', async () => {
    const r = await runAgentStep({ router: routerOf(modelWith([{ type: 'text', text: '끝' }], 'stop')), system: 's', messages: [{ role: 'user', content: 'x' }], tools: computerToolSet() });
    expect(r).toMatchObject({ text: '끝', calls: [] });
  });

  it('도구 결과 메시지를 이어 붙여 다음 호출에 넣을 수 있다(이미지 포함)', async () => {
    const seen: Array<{ prompt: unknown }> = [];
    const m = modelWith([{ type: 'text', text: '봤어요' }], 'stop', seen);
    const call = { id: 'c1', name: 'browser_screenshot', input: {} };
    const tr = toolResultMessage([{ call, ok: true, text: '찍었어요', image: { data: new Uint8Array([1, 2, 3]), mime: 'image/png' } }, { call: { id: 'c2', name: 'browser_click', input: {} }, ok: false, text: 'ref 가 없다' }]);
    await runAgentStep({
      router: routerOf(m),
      system: 's',
      messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'browser_screenshot', input: {} }, { type: 'tool-call', toolCallId: 'c2', toolName: 'browser_click', input: {} }] }, tr],
      tools: computerToolSet(),
    });
    const json = JSON.stringify(seen[0]!.prompt);
    expect(json).toContain('AQID'); // 이미지 base64
    expect(json).toContain('ref 가 없다');
  });
});

describe('제목', () => {
  it('가벼운 모델 답을 한 줄로 다듬는다', async () => {
    const light = modelWith([{ type: 'text', text: '「데이트 코스 조사」\n다른 줄' }], 'stop');
    expect(await suggestTaskTitle(routerOf(modelWith([], 'stop'), light), '서울 데이트 코스 찾아줘')).toBe('데이트 코스 조사');
  });
  it('제목 재료는 최근 사용자 말과 모델이 하려는 일(「hello」 뒤 문서 다시 쓰기도 그 일이 제목이 된다)', () => {
    const s = titleSource(['2027년 공휴일 정리해줘', 'hello'], [{ name: 'file_write', input: { path: '2027_공휴일.md', content: '긴 내용' } }]);
    expect(s).toContain('이전 말: 2027년 공휴일 정리해줘');
    expect(s).toContain('이번 말: hello');
    expect(s).toContain('할 일: 문서 파일 쓰기 2027_공휴일.md');
    expect(s).not.toContain('file_write');
    expect(s).not.toContain('긴 내용');
  });
  it('제목 지시에 「카드 제목」 같은 메타 낱말을 쓰지 않고, 이모지 예시를 준다', async () => {
    const seen: Array<{ prompt: Array<{ content: unknown }> }> = [];
    const light = modelWith([{ type: 'text', text: '📅 2027년 공휴일 정리' }], 'stop', seen);
    expect(await suggestTaskTitle(routerOf(modelWith([], 'stop'), light), 'x')).toBe('📅 2027년 공휴일 정리');
    const system = String(seen[0]!.prompt[0]!.content);
    expect(system).not.toContain('카드');
    expect(system).toContain('이모지');
    expect(system).toContain('도구·함수 이름');
  });
  it('다듬기·대체 제목', () => {
    expect(cleanTitle('"제목".')).toBe('제목');
    expect(cleanTitle('작업 카드 제목: 📅 공휴일 정리')).toBe('📅 공휴일 정리');
    // 모델이 도구 이름을 옮겨 적어도 제목에는 남지 않는다(F4′).
    expect(cleanTitle('🌐 browser_open 페이지 내용 문서화')).toBe('🌐 페이지 내용 문서화');
    // 첫 줄이 「제목:」·빈 줄·머리표뿐이어도 다음 줄에서 찾는다(F4″).
    expect(cleanTitle('제목:\n📅 2027년 공휴일 정리')).toBe('📅 2027년 공휴일 정리');
    expect(cleanTitle('\n\n## **🌐 링크 페이지 정리**')).toBe('🌐 링크 페이지 정리');
    expect(cleanTitle(' \n「」\n')).toBe('');
    // 첫 단계·가리키는 말은 뗀다(#245).
    expect(cleanTitle('🌐 차 1개 주문 페이지 열기')).toBe('🌐 차 1개 주문');
    expect(cleanTitle('☕ 같은 가게 머그컵 주문')).toBe('☕ 머그컵 주문');
    expect(cleanTitle('🛒 거기서 차 주문')).toBe('🛒 차 주문');
    expect(cleanTitle('🌐 링크 페이지 정리')).toBe('🌐 링크 페이지 정리');
    expect(cardTitle('🛒', '차 1개 주문하기')).toBe('🛒 차 1개 주문');
    expect(cardTitle('🛒', '귤을 주문할까요?')).toBe('🛒 귤 주문');
    expect(cardTitle('🛒', '차 3개 장바구니 담기')).toBe('');
    expect(cardTitle('🛒', '이대로 보내 드릴까요?')).toBe('');
    // 상태 말은 떼고, 할 일인 말은 둔다(#210).
    expect(cleanTitle('🍵 차 1개 주문 진행')).toBe('🍵 차 1개 주문');
    expect(cleanTitle('🍵 차 주문 정정 대기 중')).toBe('🍵 차 주문 정정');
    expect(cleanTitle('🛒 쿠키 주문 (취소됨)')).toBe('🛒 쿠키 주문');
    expect(cleanTitle('🛒 쿠키 주문 취소')).toBe('🛒 쿠키 주문 취소');
    expect(cleanTitle('⏳ 대기 시간 조사')).toBe('⏳ 대기 시간 조사');
  });
  it('대체 제목은 사용자 말을 자르지 않고, 하려던 일로 정해 둔 이모지+제목(F4″)', () => {
    expect(fallbackTitle([{ name: 'browser_open', input: { url: 'http://no-such-site.invalid/report' } }])).toBe('🌐 링크 페이지 정리');
    expect(fallbackTitle([{ name: 'browser_open', input: { url: 'https://search.naver.com/search.naver?query=a' } }])).toBe('🔎 웹 조사');
    expect(fallbackTitle([{ name: 'file_write', input: { path: 'a.md' } }])).toBe('📄 문서 정리');
    expect(fallbackTitle([])).toBe('📄 문서 정리');
  });
  it('다듬어 빈 제목이면 한 번 더 묻고, 그래도 비면 빈 값', async () => {
    let n = 0;
    const light = new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: 'text', text: ++n === 1 ? '제목:' : '🌤️ 서울 날씨' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] }) as never });
    expect(await suggestTaskTitle(routerOf(modelWith([], 'stop'), light), 'x')).toBe('🌤️ 서울 날씨');
    expect(n).toBe(2);
    expect(await suggestTaskTitle(routerOf(modelWith([], 'stop'), modelWith([{ type: 'text', text: ' ' }], 'stop')), 'x')).toBe('');
  });
});

describe('제목: 부탁에 없는 말을 지어내지 않는다(#252)', () => {
  const titled = async (answer: string, source: string) => suggestTaskTitle(routerOf(modelWith([], 'stop'), modelWith([{ type: 'text', text: answer }], 'stop')), source);
  it('부탁의 낱말 앞에 붙인 수식어는 뗀다', async () => {
    expect(await titled('🍪 버터쿠키 세트 1개 주문', titleSource(['응 쿠키 세트 1개 주문해 줘'], []))).toBe('🍪 쿠키 세트 1개 주문');
  });
  it('부탁이나 할 일에 있는 말은 그대로 둔다', async () => {
    expect(await titled('🍪 버터쿠키 세트 1개 주문', titleSource(['버터쿠키 있어?', '응 쿠키 세트 1개 주문해 줘'], []))).toBe('🍪 버터쿠키 세트 1개 주문');
    expect(await titled('🍜 강남 점심 맛집 조사', titleSource(['강남에서 점심 먹을 집 찾아줘'], []))).toBe('🍜 강남 점심 맛집 조사');
  });
});

describe('제목: 먼저 한 줄 말한 뒤 작업(F15)', () => {
  const LONG = '2027년 한국 공휴일과 대체공휴일 전체를 웹에서 찾아서 표 여러 개로 길게 정리해줘. 1편 월별 공휴일 표, 2편 국경일 표와 유래, 3편 연휴 계획 표로 문서 세 개로 나눠 줘.';
  const SEARCH_CALL = [{ name: 'browser_open', input: { url: 'https://search.naver.com/search.naver?query=a' } }];
  it('재료는 인용한 자료로 감싸 보내고, 생각은 끄고 출력 여유를 둔다', async () => {
    const seen: Array<{ prompt: Array<{ content: unknown }>; providerOptions?: unknown; maxOutputTokens?: number }> = [];
    const light = modelWith([{ type: 'text', text: '📅 2027 공휴일 정리' }], 'stop', seen as never);
    await suggestTaskTitle(routerOf(modelWith([], 'stop'), light), titleSource([LONG], SEARCH_CALL));
    const user = JSON.stringify(seen[0]!.prompt.at(-1));
    expect(user).toContain('<일>');
    expect(user).toContain('일 자체를 하지 않는다');
    expect(seen[0]!.maxOutputTokens).toBeGreaterThanOrEqual(150);
    expect(JSON.stringify(seen[0]!.providerOptions)).toContain('disabled');
  });
  it('첫 시도가 비면 둘째는 긴 사용자 말을 줄여 묻고, 둘 다 비면 이유(끝난 까닭·글)를 알린다', async () => {
    const prompts: string[] = [];
    const light = new MockLanguageModelV4({
      doGenerate: async (o) => {
        prompts.push(JSON.stringify(o.prompt));
        return { content: [{ type: 'text', text: '' }], finishReason: { unified: 'length', raw: 'max_tokens' }, usage, warnings: [] } as never;
      },
    });
    let got: Array<{ finishReason: string; text: string }> = [];
    const r = await suggestTaskTitle(routerOf(modelWith([], 'stop'), light), titleSource([LONG], SEARCH_CALL), undefined, (a) => (got = a));
    expect(r).toBe('');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.length).toBeLessThan(prompts[0]!.length);
    expect(got).toEqual([{ finishReason: 'length', text: '' }, { finishReason: 'length', text: '' }]);
  });
  it('끝내 비면 하려던 일의 이모지와 사용자 말의 앞 낱말로 짓는다(고정 「🔎 웹 조사」로 떨어지지 않는다)', () => {
    expect(keywordTitle(LONG, SEARCH_CALL)).toBe('🔎 2027년 한국 공휴일…');
    expect(keywordTitle('2027년 서울 벚꽃 개화 예상 시기와 명소를 조사해서 문서 하나로 써 줘.', SEARCH_CALL)).toBe('🔎 2027년 서울 벚꽃 개화 예상…');
    expect(keywordTitle('', SEARCH_CALL)).toBe('🔎 웹 조사');
    expect(keywordTitle('!!!', [{ name: 'file_write', input: { path: 'a.md' } }])).toBe('📄 문서 정리');
  });
});

describe('시스템 프롬프트', () => {
  it('컴퓨터 도구가 있으면 도구 안내가, 없으면 안내 문구가 들어간다', () => {
    expect(buildSystemPrompt({ userName: 'a', pickleName: 'b', computer: true })).toContain('browser_open');
    expect(buildSystemPrompt({ userName: 'a', pickleName: 'b' })).toContain('연결되어 있지 않습니다');
  });
});

describe('끝난 일을 다시 시키는 말(#285)', () => {
  it('새 일로 시작하게 하고, 번호가 있다는 것만으로 막지 않는다', () => {
    const prompt = buildSystemPrompt({ userName: 'a', pickleName: 'b', done: { lines: ['차 주문 완료'], hidden: 0 } });
    expect(prompt).toContain('끝난 일을 다시 시키는 말은 새 일이다');
    expect(prompt).toContain('번호를 물었고 목록에 있으면');
    expect(prompt).toContain('누르기 전에 ask_permission 으로 한 번 확인한다');
  });
});

it('묻지 않은 합계·절차를 말하지 않게 하고, 앱 화면은 있는 이름만 안내한다(#298)', () => {
  const base = buildSystemPrompt({ userName: 'a', pickleName: 'b' });
  expect(base).toContain('묻지 않은 합계');
  expect(base).toContain('절차는 묻지 않으면 말하지 않습니다');
  for (const turn of [true, false]) {
    const prompt = buildSystemPrompt({ userName: 'a', pickleName: 'b', vault: { secrets: [], turn } });
    for (const name of ['나의 피클', '연결된 앱 및 서비스', '연결된 결제 수단', '추가 비밀 정보', '접근 기록', '카드·연결 접근 끄기', '2단계 인증 키(선택)', '연결 끊기', '처음 넣는 곳이에요']) expect(prompt).toContain(name);
    expect(prompt).not.toContain('확인 카드');
  }
});

describe('제목 다듬기', () => {
  it('백틱은 빼고, 넘치면 낱말 사이에서 자르고 말줄임표를 붙인다', () => {
    expect(cleanTitle('🖥️ PC 에서 `exit 3` 실행')).toBe('🖥️ PC 에서 exit 3 실행');
    expect(shorten('PC 에서 exit 3 실행해', 15)).toBe('PC 에서 exit 3…');
    const long = cleanTitle(`📄 ${'보고서 '.repeat(20)}`);
    expect(long.endsWith('보고서…')).toBe(true);
    expect([...long].length).toBeLessThanOrEqual(40);
  });

});
