// 내 PC 규칙(#667): 「PC 에서 `명령` 실행해」 → use_pc → pc_run → 결과를 옮긴다.
// 「메모장에 … 적어 줘」 → use_pc → screen_windows → screen_use → screen_read → screen_type.
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';

const ASK = /PC ?에서 `([^`]+)` ?실행해/;
const NOTE = /메모장에 (.+?)(?:라고)? ?(?:적어|써) ?줘/;

export const pcRules: FeatureRule = (r, said, _system, tools) => {
  const blocks = r.messages.flatMap((m) => (Array.isArray(m.content) ? m.content.map((b) => ({ role: m.role, ...b }) as Record<string, unknown>) : [{ role: m.role, type: 'text', text: m.content }]));
  // 지금 차례(작업이면 작업을 연 때)의 말만 본다. 이력의 앞선 PC 명령이 다음 말이나 다른 작업을 가로채지 않게.
  const firstCall = r.messages.findIndex((m) => Array.isArray(m.content) && m.content.some((c) => (c as { type?: string }).type === 'tool_use'));
  const turn = r.messages.slice(0, firstCall < 0 ? undefined : firstCall).findLast((m) => m.role === 'user');
  const texts = !turn ? [] : Array.isArray(turn.content) ? turn.content.map((c) => String((c as { text?: string }).text ?? '')) : [String(turn.content)];
  const asked = (ask: RegExp) => ask.exec(said)?.[1] ?? texts.map((t) => ask.exec(t)?.[1]).findLast(Boolean);
  const command = asked(ASK);
  const note = command ? undefined : asked(NOTE);
  if (!command && !note) return null;
  // 자동화를 만든 차례의 명령은 자동화가 할 일이다. 지금 PC 에서 하지 않는다.
  if (blocks.some((b) => b.type === 'tool_use' && b.name === 'create_automation')) return null;
  // PC 를 받지 못한 작업(바깥 신호가 시작한 것)은 그렇게 답한다.
  if (!tools.has('use_pc')) return tools.has('end_declined') ? [{ type: 'text', text: '이 일에서는 PC 를 쓸 수 없어요.' }] : null;
  const called = (name: string) => blocks.find((b) => b.type === 'tool_use' && b.name === name);
  const resultOf = (call: Record<string, unknown>) => {
    const result = blocks.find((b) => b.type === 'tool_result' && b.tool_use_id === call.id)?.content;
    return typeof result === 'string' ? result : ((result ?? []) as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n');
  };
  const chosen = called('use_pc');
  if (chosen && resultOf(chosen).startsWith('연결한 PC 가 없다')) return [{ type: 'text', text: '연결한 PC 가 없어요. 「내 PC」에서 「PC 추가」를 먼저 해 주세요.' }];
  if (note) {
    if (!chosen) return [{ type: 'tool_use', name: 'use_pc', input: {} }];
    return writeNote(note, tools, called, resultOf);
  }
  const ran = called('pc_run');
  if (ran) {
    const text = resultOf(ran);
    // 거절 결과는 모델에게 하는 말이라 옮기지 않는다.
    return [{ type: 'text', text: text.startsWith('사용자가 거절해') ? '말씀대로 실행하지 않았어요.' : `PC 의 답: ${text}` }];
  }
  if (!chosen) return [{ type: 'tool_use', name: 'use_pc', input: {} }];
  return tools.has('pc_run') ? [{ type: 'tool_use', name: 'pc_run', input: { command, explain: '부탁한 명령' } }] : null;
};

/** 창 목록에서 메모장을 골라 읽고, 첫 글 칸에 적는다. */
function writeNote(
  note: string,
  tools: ReadonlySet<string>,
  called: (name: string) => Record<string, unknown> | undefined,
  resultOf: (call: Record<string, unknown>) => string,
): Block[] {
  const say = (text: string): Block[] => [{ type: 'text', text }];
  const use = (name: string, input: Record<string, unknown>): Block[] => [{ type: 'tool_use', name, input }];
  if (!tools.has('screen_windows')) return say('이 PC 에서는 화면을 다룰 수 없어요.');
  const typed = called('screen_type');
  if (typed) return say(resultOf(typed).split('\n')[0]!);
  const listed = called('screen_windows');
  if (!listed) return use('screen_windows', {});
  const window = /\[(\d+)\] (?:메모장|notepad)/i.exec(resultOf(listed))?.[1];
  if (!window) return say('메모장 창이 없어요. 메모장을 열어 주세요.');
  const picked = called('screen_use');
  if (!picked) return use('screen_use', { window: Number(window) });
  if (resultOf(picked).startsWith('사용자가 거절해')) return say('말씀대로 적지 않았어요.');
  const read = called('screen_read');
  if (!read) return use('screen_read', {});
  const ref = /\[([^\]\s]+)\] (?:Edit|Document)\b/.exec(resultOf(read))?.[1];
  return ref ? use('screen_type', { ref, text: note, mode: 'insert', effect: 'none' }) : say('메모장에서 적을 칸을 찾지 못했어요.');
}
