import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jsonSchema, tool, type ModelMessage, type ToolSet } from 'ai';
import { describe, expect, it } from 'vitest';
import { parseRequest } from '../../../apps/claude-bridge/src/request.js';
import * as agent from '../src/index.js';

/** 모델 다리로 나가는 요청을 다리의 해석기에 그대로 넣는다. */
type Call = (router: agent.ModelRouter, root: agent.ModelRouter) => Promise<unknown>;

/** `router` 는 이 계정의 공급자로 고정한 것, `root` 는 고르기 전의 것. */
async function sent(call: Call, thinking: Array<string | null> = []): Promise<string[]> {
  const results: string[] = [];
  const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    try {
      thinking.push(parseRequest(JSON.parse(String(init?.body))).thinking);
      results.push('ok');
    } catch (e) {
      results.push((e as Error).message);
    }
    return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: '여기까지' } }, { status: 400 });
  }) as typeof globalThis.fetch;
  const env = { ANTHROPIC_API_KEY: 'unused', MODEL_BRIDGE_URL: 'http://bridge.test', MODEL_BRIDGE_TOKEN: 'fake-bridge-token' };
  const router = agent.createModelRouter(agent.loadLlmConfig(env), { providers: agent.loadModelProviders(env, { fetch }).providers, log: () => {} });
  await call(agent.pickRouter(router, 'u').router, router).catch(() => {});
  return results;
}

const now = new Date('2026-03-05T12:00:00+09:00');
const messages: ModelMessage[] = [{ role: 'user', content: '내일 예약 알아봐 줘' }];
/** 도구를 부른 뒤의 다음 차례(그림이 붙은 결과 포함). */
const afterTool: ModelMessage[] = [
  ...messages,
  { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'look', input: {} }] },
  agent.toolResultMessage([{ call: { id: 't1', name: 'look', input: {} }, ok: true, text: '화면', image: { data: new Uint8Array([137, 80, 78, 71]), mime: 'image/png' } }]),
];

const toolSets: Record<string, ToolSet> = {
  computer: agent.computerToolSet(),
  permission: agent.permissionToolSet(),
  screen: agent.screenToolSet(true),
  vault: agent.vaultToolSet(),
  vaultTurn: agent.vaultTurnToolSet(),
  decline: agent.declineToolSet(),
  takeover: agent.takeoverToolSet(),
  usePc: agent.usePcToolSet(),
  pc: agent.pcToolSet(),
  setting: agent.settingToolSet(),
  card: agent.cardToolSet(),
  phoneCall: agent.phoneCallToolSet(),
  phoneTalk: agent.phoneTalkToolSet(),
  realPhone: agent.realPhoneToolSet(),
  realPhoneCall: agent.realPhoneCallToolSet(),
  proposePhoneCall: agent.proposePhoneCallToolSet(),
  peer: agent.peerToolSet(['reply', 'ask_owner', 'propose', 'request_owner_action']),
  ownerPeer: agent.ownerPeerToolSet({ talk: true, cancel: true, remember: true, invite: true }),
  schedule: agent.scheduleToolSet({ existing: true }),
  briefing: agent.briefingToolSet(),
  connection: agent.connectionToolSet(['google', 'naver']),
  lookUp: agent.lookUpToolSet({ addEvent: true }),
  addEvent: agent.addEventToolSet(),
  automation: agent.automationToolSet({ kinds: ['mail', 'calendar'], existing: true }),
};

const step = (router: agent.ModelRouter, tools: ToolSet, history = messages) => agent.runAgentStep({ router, system: '너는 피클', messages: history, tools, now });

const kinds: Array<[string, Call]> = [
  ['채팅', (router) => agent.runChatTurn({ router, context: { userName: '사용자', pickleName: '피클' } as agent.PromptContext, history: [{ role: 'user', text: '안녕' }] })],
  ...Object.entries(toolSets).map(([name, tools]): [string, Call] => [`도구 차례: ${name}`, (router) => step(router, tools)]),
  ['도구 결과 뒤의 차례', (router) => step(router, toolSets.computer!, afterTool)],
  ['통화(흘려받기)', (router) => agent.streamAgentStep({ router, system: '너는 피클', messages, tools: toolSets.phoneTalk!, now, nowAfterSaid: true, urgent: true }, () => {})],
  ['탐색(가벼운 모델, 도구 없음)', (router) => agent.runAgentStep({ router, role: 'light', priority: 'back', system: '읽어라', messages, tools: {}, maxOutputTokens: 1000 })],
  ['연결 직후 읽기 도구 고르기', (router) => agent.pickReadTool(router, { system: '골라라', tools: { mcp__wiki__list_pages: tool({ description: '문서 목록', inputSchema: jsonSchema({ type: 'object', properties: {} }) }) } })],
  ['읽기·요약', (_router, root) => agent.runReader({ router: root, userId: 'u', allowed: ['bridge'], system: '요약해라', prompt: '글', priority: 'back', log: () => {} })],
  ['제목', (router) => agent.suggestTaskTitle(router, '이번 말: 내일 날씨 알려 줘')],
  ['이어 보낸 말 나누기', (router) => agent.splitAsks(router, ['가람식당 번호 알려 줘', '내일 날씨 알려 줘'])],
  ['제목 다시 짓기', (router) => agent.suggestRetitle(router, '지금 제목: 날씨')],
  ['전화 내용 판정', (router) => agent.phoneContentAllowed(router, { purpose: '예약 문의' })],
  ['전화 물음의 채팅 답 판정', (router) => agent.phoneAnswerVerdict(router, { question: '7시는 안 된대요. 8시도 괜찮을까요?', proposed: true, said: '그렇게 해요' })],
  ['전화 답 옮기기', (router) => agent.phoneAnswerKorean(router, { question: '4시는 어떠세요?', said: 'Is 5 OK?' })],
  ['전화 카드 옮기기', (router) => agent.phoneCardKorean(router, { purpose: 'Table reservation', items: '', disclose: [] })],
  ['전화 카드의 보일 용건', (router) => agent.phonePurposeShown(router, '예약 문의', 'en')],
  ['통화의 말 옮기기', (router) => agent.phoneSpokenLine(router, '안녕하세요', 'en')],
  ['전화번호 출처 판정', (router) => agent.phoneSourceAllowed(router, { contact: '바른치과', number: '02-345-6789', url: 'https://dental.example/', title: '바른치과', text: '예약 전화 02-345-6789' })],
  ['실제 전화의 긍정 판정', (router) => agent.classifyPhoneReply(router, { said: '3시 맞을까요?', heard: '네' })],
  ['실제 전화의 거절 판정', (router) => agent.classifyPhoneRefusal(router, ['다시 전화하지 마세요'])],
  ['상대가 끊은 통화의 판정', (router) => agent.classifyPhoneEnding(router, { kind: 'book', purpose: '예약', lines: [{ n: 1, speaker: 'other', text: '그날은 어려워요' }] }, AbortSignal.timeout(5_000))],
  ['실제 전화의 연락 부탁 판정', (router) => agent.classifyPhoneContact(router, { lines: [{ n: 1, speaker: 'other', text: '연락처 하나만요' }] })],
  ['실제 전화의 같은 물음 판정', (router) => agent.classifyPhoneSameQuestion(router, { answered: ['주차되나요?'], question: '차 댈 수 있나요?' })],
  ['나가는 말 검사', (router) => agent.checkOutbound(router, { text: '안녕하세요', never: [], note: '', owner: [] })],
  ['당부가 허락한 것', (router) => agent.allowedByNote(router, { note: '주소는 말해도 돼', items: ['주소'] })],
  ['말하지 않는 것 빼기', (router) => agent.stripNever(router, { text: '안녕하세요', never: ['주소'] })],
  ['결제 누름 판정', (router) => agent.judgePay(router, { host: 'shop.example', title: '', headings: [], button: '결제하기', role: 'button', amounts: [], around: '', cardField: false, pressed: [], approval: null, rules: [] })],
];

describe('모델 다리의 요청 해석기', () => {
  it.each(kinds)('%s 요청을 받는다', async (_name, call) => {
    const results = await sent(call);
    expect(results.length).toBeGreaterThan(0);
    expect([...new Set(results)]).toEqual(['ok']);
  });

  it.each<[string, Call, string]>([
    ['통화의 답', (router) => agent.streamAgentStep({ router, system: '너는 피클', messages, tools: toolSets.realPhone!, quiet: true }, () => {}), 'between_tools'],
    ...kinds.filter(([name]) => /실제 전화의|끊은 통화/.test(name)).map(([name, call]): [string, Call, string] => [name, call, 'disabled']),
  ])('통화의 답과 상대 말 판정은 생각 없이 부른다: %s', async (_name, call, type) => {
    const thinking: Array<string | null> = [];
    await sent(call, thinking);
    expect([...new Set(thinking)]).toEqual([type]);
  });

  it('모델을 직접 부르는 곳이 늘면 위 목록에 종류를 더한다', () => {
    const server = fileURLToPath(new URL('../../../', import.meta.url));
    const found: Record<string, number> = {};
    for (const group of ['apps', 'packages'])
      for (const name of readdirSync(join(server, group))) {
        const src = join(server, group, name, 'src');
        for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
          const code = readFileSync(join(src, file), 'utf8');
          const calls = code.match(/\b(generateText|streamText|generateObject|streamObject)\(|\banthropic\.tools\./g)?.length ?? 0;
          if (calls) found[relative(server, join(src, file)).replaceAll('\\', '/')] = calls;
        }
      }
    expect(found).toEqual({
      'packages/agent/src/asks.ts': 1,
      'packages/agent/src/loop.ts': 4,
      'packages/agent/src/payJudge.ts': 1,
      // 로컬 모델을 손으로 확인하는 명령. 다리로 가지 않는다.
      'packages/agent/src/localCheck.ts': 1,
      'packages/agent/src/peer.ts': 3,
      'packages/agent/src/phone.ts': 6,
      'packages/agent/src/reader.ts': 2,
      'packages/agent/src/realPhoneTalk.ts': 5,
      'packages/agent/src/turn.ts': 1,
    });
  });
});
