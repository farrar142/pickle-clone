// 연결한 서버의 도구(명세 18 §9, 19 §4). 채팅과 작업이 같은 정의·판정·카드를 쓴다.
import { jsonSchema, tool, type ToolSet } from 'ai';
import type { ToolConfirm } from '../../base/feature.js';
import { argumentRows, cardHead } from '../cardRows.js';
import { callMcp, hashOf, MCP_MAX_DESCRIPTION, needsCard, type McpEntry } from '../calls.js';
import type { McpChatItemMaker, McpTurn } from './item.js';

/** 이번 차례에 서버마다 돌려준 글. 차례의 표시 객체에 매단다(모델 호출마다 도구를 새로 올린다). */
const turns = new WeakMap<object, Map<string, string[]>>();

export const toolSet = (entries: readonly McpEntry[]): ToolSet =>
  Object.fromEntries(entries.map((e) => [e.name, tool({ description: (e.tool.description ?? '').slice(0, MCP_MAX_DESCRIPTION), inputSchema: jsonSchema(e.tool.inputSchema) })]));

/** 쓰기 도구를 줄 때: 모델이 미리 물으면 서버의 허락 카드와 겹쳐 두 번 묻는다. */
export const directGuides = (entries: readonly McpEntry[]): string[] =>
  entries.some((e) => !e.read || (e.server.user && !e.allowed))
    ? ['- 연결한 서비스의 도구(mcp__ 로 시작)로 하는 일은 ask_permission 을 부르지 않고 바로 그 도구를 부른다. 말로도 먼저 확인하지 않는다. 그 도구의 허락 카드는 서버가 띄운다. 자율 수준·예외의 허락 지침보다 이 줄이 먼저이며, 다른 동작에는 해당하지 않는다.']
    : [];

/** 서비스 상태에 따라 싣는 줄. */
export const stateGuides = (services: McpTurn['services']): string[] => [
  ...(services.some((s) => s.state === '연결됨') ? ['- 「연결됨」인 서비스를 쓰는 부탁은 그 서비스의 도구로 바로 하고, 답에 연결·추가 이야기를 넣지 않는다.'] : []),
  ...(services.some((s) => s.state !== '연결됨')
    ? ['- 「연결 안 됨」·「다시 연결해야 함」인 서비스에 있을 것을 부탁받으면(그 앱의 회의록·문서를 찾아 달라는 말 등) 「검색 기능이 없다」고 하지 않습니다. 그 서비스의 연결이 끊겨 있다고 말하고 「연결된 앱」 화면에서 연결해 달라고 권합니다(open_screen 이 있으면 connections 를 연다).']
    : []),
];

/** 카드는 서비스, 하는 일, 인자 전체를 보인다. */
export function mcpCard({ server, tool }: McpEntry, args: unknown): ToolConfirm {
  const head = cardHead(server.name, tool);
  return {
    emoji: '🔌',
    title: head.title,
    rows: [{ label: '서비스', value: server.name }, ...head.rows, ...argumentRows(tool, args)],
    pin: { serverId: server.id, tool: tool.name, hash: hashOf(server, tool) },
  };
}

export const connectedItem: McpChatItemMaker = ({ deps, ctx, settings, entries, services, fetchFor, guardOf }) => {
  const results = (ctx.marks && turns.get(ctx.marks)) ?? new Map<string, string[]>();
  if (ctx.marks) turns.set(ctx.marks, results);
  const find = (name: string) => entries.find((e) => e.name === name)!;
  const needs = (entry: McpEntry, args: unknown) => needsCard(entry, args, ctx.marks?.tainted === true, [ctx.userText, ...(results.get(entry.server.id) ?? [])]);
  return {
    tools: toolSet(entries),
    guides: [...stateGuides(services), ...directGuides(entries)],
    handsOff: (call) => needs(find(call.name), call.input),
    async run(call) {
      if (needs(find(call.name), call.input)) return { call, ok: false, text: '허락이 필요한 호출이라 여기서는 실행하지 않았다. 했다고 말하지 않는다.' };
      const { server, tool, read } = find(call.name);
      const out = await callMcp({ ...deps, fetch: fetchFor(server), guard: guardOf(server), env: settings.env }, { userId: ctx.userId, server, tool: tool.name, args: call.input, read, ...(server.user ? { hash: hashOf(server, tool) } : {}) });
      if (out.ok) results.set(server.id, [...(results.get(server.id) ?? []), out.text]);
      return { call, ok: out.ok, text: out.text };
    },
  };
};
