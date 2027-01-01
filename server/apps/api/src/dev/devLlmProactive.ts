// 먼저 말하기의 끄기·켜기 규칙(명세 22 §9). 「아무것도 먼저 말하지 마」·「그만 제안해」·「… 메일은 알리지 마」·「다시 제안해」.
import type { FeatureRule } from './devLlmFeatures.js';

const ALL = ['mail', 'calendar', 'deadline', 'followup', 'reply_check', 'greeting', 'briefing'];
const RULES: ReadonlyArray<[RegExp, boolean, string[]]> = [
  [/아무것도 먼저 말하지 ?마/, false, ALL],
  [/다시 먼저 말해/, true, ALL],
  [/그만 제안해/, false, ['mail', 'calendar']],
  [/다시 제안해/, true, ['mail', 'calendar']],
  [/마감 알림 하지 ?마/, false, ['deadline']],
  [/마감 알림 다시/, true, ['deadline']],
  [/답장 확인하지 ?마/, false, ['reply_check']],
];

export const proactiveRules: FeatureRule = (_r, said, _system, tools) => {
  if (!tools.has('set_proactive')) return null;
  const use = (input: Record<string, unknown>) => [{ type: 'tool_use' as const, name: 'set_proactive', input: { quote: said, ...input } }];
  const word = /^(.{2,20}) (?:메일|일정)(?:은|는) 알리지 ?마/.exec(said);
  if (word) return use({ on: false, mute: { type: 'word', value: word[1] } });
  const rule = RULES.find(([re]) => re.test(said));
  return rule ? use({ on: rule[1], kinds: rule[2] }) : null;
};
