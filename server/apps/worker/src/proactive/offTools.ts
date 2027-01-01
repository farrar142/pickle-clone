// 대화의 set_proactive(명세 22 §9).
import { PROACTIVE_GUIDE, PROACTIVE_KINDS, proactiveToolSet, SET_PROACTIVE, type AgentCall, type ProactiveKind } from '@pickle/agent';
import type { ChatToolContext, ChatToolResult, FeatureDeps, WorkerFeature } from '@pickle/core/base/feature.js';
import { isOff, proactiveOf, type Mute, type Proactive } from '@pickle/core/base/proactive.js';
import { QUOTE_MISMATCH_TEXT } from '@pickle/core/base/settings.js';
import { applyProactive, type Change } from './off.js';

const NAMES: Record<ProactiveKind, string> = { mail: '메일 제안', calendar: '일정 제안', deadline: '마감 알림', followup: '다시 꺼내기', reply_check: '답장 확인', greeting: '안부', briefing: '아침 브리핑' };

export const OFF_TEXT = '말씀하신 것은 이제 먼저 말하지 않을게요. 정해 두신 알림과 자동화는 그대로예요.';
export const ON_TEXT = '다시 켰어요.';

function guideLines(p: Proactive): string[] {
  const off = PROACTIVE_KINDS.filter((k) => isOff(p, k)).map((k) => `${NAMES[k]}(${k})`);
  return [
    PROACTIVE_GUIDE,
    ...(off.length > 0 ? [`- 지금 끈 것: ${off.join(', ')}`] : []),
    ...(p.mutes.length > 0 ? [`- 지금 말하지 않는 대상: ${p.mutes.map((m) => (m.type === 'ad' ? 'ad' : `${m.type} 「${m.value}」`)).join(', ')}`] : []),
  ];
}

/** 모델이 낸 값에서 바꿀 것. 맞지 않으면 모델에 돌려줄 까닭. */
export function changeOf(input: unknown, userText: string): Change | string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const quote = typeof i.quote === 'string' ? i.quote.trim() : '';
  if (!quote || !userText.includes(quote)) return QUOTE_MISMATCH_TEXT;
  if (typeof i.on !== 'boolean') return 'on 이 없다.';
  const kinds = PROACTIVE_KINDS.filter((k) => Array.isArray(i.kinds) && i.kinds.includes(k));
  const raw = i.mute as { type?: unknown; value?: unknown } | undefined;
  let mute: Mute | undefined;
  if (raw?.type === 'sender' || raw?.type === 'word') {
    const value = typeof raw.value === 'string' ? raw.value.trim() : '';
    // 다시 켤 때는 적어 둔 값을 고른다. 새로 끄는 값은 사용자의 말에 있어야 한다.
    if (!value || (!i.on && !userText.includes(value))) return 'mute 의 value 는 사용자의 말에 있는 글이다.';
    mute = { type: raw.type, value };
  } else if (raw?.type === 'ad') mute = { type: 'ad', value: '' };
  if (kinds.length === 0 && !mute) return '끄거나 켤 갈래(kinds)나 대상(mute)이 없다. 무엇을 그만할지 사용자에게 묻는다.';
  return { on: i.on, kinds, ...(mute ? { mute } : {}) };
}

async function runOne(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall): Promise<ChatToolResult> {
  const change = changeOf(call.input, ctx.userText);
  if (typeof change === 'string') return { call, ok: false, text: change, fallback: '바꾸지 못했어요. 무엇을 그만할지 다시 말해 주세요.' };
  await applyProactive(deps, ctx.userId, change);
  const what = [...change.kinds.map((k) => NAMES[k]), ...(change.mute ? [change.mute.type === 'ad' ? '광고' : change.mute.value] : [])];
  const text = change.on
    ? `${JSON.stringify({ ok: true, on: what })}\n무엇을 다시 켰는지 짧게 말한다. 다시 켠 뒤의 것부터 알린다.`
    : `${JSON.stringify({ ok: true, off: what })}\n무엇을 껐는지 짧게 말한다. 사용자가 정해 둔 알림과 자동화는 그대로다.`;
  return { call, ok: true, text, fallback: change.on ? ON_TEXT : OFF_TEXT };
}

export const proactiveOffFeature: WorkerFeature = {
  name: 'proactive-off',
  async chatTools(deps, ctx) {
    const p = await proactiveOf(deps.db, ctx.userId);
    return {
      tools: proactiveToolSet(),
      guides: guideLines(p),
      plain: p.mutes.length === 0,
      async run(calls) {
        const out: ChatToolResult[] = [];
        for (const call of calls) {
          if (call.name === SET_PROACTIVE) out.push({ ...(await runOne(deps, ctx, call)), about: { op: 'update', tool: 'proactive', words: [JSON.stringify(call.input)], quotes: null } });
        }
        return out;
      },
    };
  },
};
