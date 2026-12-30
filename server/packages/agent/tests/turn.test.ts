import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { AUTONOMY_GUIDES, COMMON_PERMISSION_GUIDES, CONVERSATION_START, buildSystemPrompt, runChatTurn, toModelMessages, type ModelRouter } from '../src/index.js';

const reply = (text: string) =>
  ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } },
  warnings: [],
  }) as never;

describe('toModelMessages', () => {
  it('이어진 같은 쪽 말은 합치고 맨 앞 피클 말은 자리표시 사용자 말 뒤에 남긴다', () => {
    expect(
      toModelMessages([
        { role: 'pickle', text: '안녕하세요' },
        { role: 'pickle', text: '무엇을 도와드릴까요' },
        { role: 'user', text: '날씨' },
        { role: 'user', text: '알려줘' },
        { role: 'pickle', text: '맑아요' },
        { role: 'user', text: '고마워' },
      ]),
    ).toEqual([
      { role: 'user', content: CONVERSATION_START },
      { role: 'assistant', content: '안녕하세요\n무엇을 도와드릴까요' },
      { role: 'user', content: '날씨\n알려줘' },
      { role: 'assistant', content: '맑아요' },
      { role: 'user', content: '고마워' },
    ]);
  });
});

describe('runChatTurn', () => {
  it('시스템 프롬프트 요지와 최근 이력이 모델 입력에 들어가고 답 글을 돌려준다', async () => {
    const seen: unknown[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (o) => {
        seen.push(o.prompt);
        return reply(' 안녕하세요, 지은님! ');
      },
    });
    const router: ModelRouter = { model: () => model };
    const text = await runChatTurn({
      router,
      context: { userName: '지은', pickleName: '피클이' },
      history: [
        { role: 'user', text: '어제 얘기한 거 기억해?' },
        { role: 'pickle', text: '네, 기억해요.' },
        { role: 'user', text: '그럼 이어서 해줘' },
      ],
    });
    expect(text).toBe('안녕하세요, 지은님!');
    const prompt = seen[0] as Array<{ role: string; content: unknown }>;
    const system = String(prompt[0]!.content);
    expect(prompt[0]!.role).toBe('system');
    for (const point of ['지은님 대신 일하는', '피클이', '사용자가 방금 쓴 말의 언어를 따라', '/workspace/tasks/{taskId}/', '결제 수단(카드)은 다룰 수 없습니다']) expect(system).toContain(point);
    expect(prompt.slice(1).map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(JSON.stringify(prompt.at(-1))).toContain('그럼 이어서 해줘');
  });

  it('진행 중 작업이 있으면 시스템 프롬프트에 제목·현재 단계가 들어간다', () => {
    const p = buildSystemPrompt({ userName: 'a', pickleName: 'b', activeTasks: [{ title: '서울 데이트 코스 조사', step: '검색 중' }] });
    expect(p).toContain('서울 데이트 코스 조사 — 검색 중');
  });

  it('시스템 프롬프트는 지금 되는 일(웹 조사·문서 정리)만 말하고 메일·일정은 못 한다고 한다', () => {
    const p = buildSystemPrompt({ userName: 'a', pickleName: 'b' });
    expect(p).toContain('웹에서 조사하고 문서로 정리하는 일, 그리고 사이트에서의 간단한 동작(장바구니·주문 단추 등)');
    expect(p).toContain('메일·일정');
    expect(p).toContain('말하지 않습니다');
  });

  it('시스템 프롬프트는 [기록] 줄을 사실로 보고 도구 호출이 안 보인다고 자기 결과를 부인하지 말라고 한다(#124)', () => {
    for (const computer of [true, false]) {
      const p = buildSystemPrompt({ userName: 'a', pickleName: 'b', computer });
      expect(p).toContain('「[기록]」 줄은 시스템이 남긴 사실 기록');
      expect(p).toContain('부인하거나 믿지 말라고 하지 않습니다');
      // 취소한 일은 스스로 다시 시작하지 않는다(명세 16 §5).
      expect(p).toContain('다시 시작하거나 예약하지 않습니다');
    }
  });

  it('컴퓨터 도구가 있으면, 작업이 끝날 때 브라우저 상태가 사라지며 남아 있다고 말하지 않는다고 알린다', () => {
    const p = buildSystemPrompt({ userName: 'a', pickleName: 'b', computer: true });
    expect(p).toContain('브라우저 상태(장바구니·로그인·입력 중인 내용)는 사라집니다');
    expect(p).toContain('남아 있다고');
  });

  it('자율 수준마다 이름·지침이 다르고, 비어 있으면 ask_always 다', () => {
    const of = (autonomy: string | null) => buildSystemPrompt({ userName: 'a', pickleName: 'b', autonomy });
    const levels = ['ask_always', 'ask_irreversible', 'ask_when_needed'] as const;
    for (const id of levels) {
      expect(of(id)).toContain(`자율 수준: ${AUTONOMY_GUIDES[id].name} (${id})\n${AUTONOMY_GUIDES[id].guide}`);
      for (const common of COMMON_PERMISSION_GUIDES) expect(of(id)).toContain(common);
    }
    expect(new Set(levels.map((id) => AUTONOMY_GUIDES[id].guide)).size).toBe(3);
    expect(of(null)).toBe(of('ask_always'));
    expect(of(null)).toContain('사이트 주문 단추를 예로');
  });

  it('빈 답이나 사용자 말로 끝나지 않는 이력은 오류', async () => {
    const router: ModelRouter = { model: () => new MockLanguageModelV4({ doGenerate: async () => reply('  ') }) };
    await expect(runChatTurn({ router, context: { userName: 'a', pickleName: 'b' }, history: [{ role: 'user', text: 'x' }] })).rejects.toThrow('빈 답');
    await expect(runChatTurn({ router, context: { userName: 'a', pickleName: 'b' }, history: [{ role: 'pickle', text: 'x' }] })).rejects.toThrow();
  });
});
