/**
 * 가짜 모델의 피클끼리 대화 규칙(명세 05 §15). 알아듣는 말은 `docs/dev-llm.md` 「피클끼리 대화」다.
 * 말하는 쪽은 첫 차례와 받은 말의 규칙을 나눈다.
 */
import { namesRecipient, NOTE_PERMITS_SYSTEM, STRIP_NEVER_SYSTEM } from '@pickle/agent';
import type { Block, LlmRequest } from './devLlmRules.js';

const text = (t: string): Block => ({ type: 'text', text: t });
const use = (name: string, input: Record<string, unknown>): Block => ({ type: 'tool_use', name, input });

/** 나가는 검사(가벼운 모델)의 시스템 프롬프트 앞머리. 서버 규칙을 지난 글은 모두 내보낸다. */
export const isGuard = (system: string): boolean => system.startsWith('당신은 개인 비서가 다른 사람에게 보내려는 글을 검사');
export const guardPass = (): Block[] => [text(JSON.stringify({ blocked: 'none' }))];

export const isNotePermits = (system: string): boolean => system === NOTE_PERMITS_SYSTEM;
/** 당부에 「말해」가 있으면 그 당부에 낱말이 나오는 항목을 허락한 것으로 본다. */
export function notePermits(content: string): Block[] {
  const { note, items } = JSON.parse(content) as { note: string; items: string[] };
  const named = (item: string) => item.split(/\s+/).some((w) => w.length > 1 && note.includes(w.slice(0, Math.max(2, w.length - 1))));
  return [text(JSON.stringify({ allowed: /말해/.test(note) ? items.flatMap((item, n) => (named(item) ? [n] : [])) : [] }))];
}

export const isStripNever = (system: string): boolean => system === STRIP_NEVER_SYSTEM;
/** 말하지 않는 줄이 글에 그대로 있으면 그 부분만 뺀다. */
export function stripStub(content: string): Block[] {
  const { text: said, never } = JSON.parse(content) as { text: string; never: string[] };
  const kept = never.reduce((t, line) => t.split(line).join(''), said);
  return [text(JSON.stringify({ kept: kept.trim(), removed: kept !== said }))];
}

export const isSpeaker = (system: string): boolean => system.startsWith('당신은 「') && system.includes('대신해 상대 「');

/** 용건 말을 읽는 모델(도구 없음). */
export const isPeerReader = (system: string): boolean => /너는 사용자의 피클이다\.[^\n]*상대/.test(system);
/** 상대 쪽이 마지막으로 한 말을 그대로 옮긴다. */
export function readPeerStub(content: string): Block[] {
  const heard = [...content.matchAll(/쪽 피클: (.*)$/gm)].at(-1)?.[1];
  return [text(heard ?? '답을 찾지 못했어요.')];
}

/** 문맥의 「알려 줘도 되는 주인의 정보」 줄. */
function factsIn(system: string): string[] {
  const section = /^## 알려 줘도 되는 주인의 정보\n((?:- .*(?:\n|$))*)/m.exec(system)?.[1] ?? '';
  return section.split('\n').flatMap((l) => (l.startsWith('- ') ? [l.slice(2)] : []));
}

/** `[지금]` 줄의 날짜에서 다음 토요일 19:00. 줄이 없으면 null. */
function nextSaturday(r: LlmRequest): string | null {
  const now = [...JSON.stringify(r.messages).matchAll(/\[지금\] (\d+)년 (\d+)월 (\d+)일/g)].at(-1);
  if (!now) return null;
  const at = new Date(Date.UTC(Number(now[1]), Number(now[2]) - 1, Number(now[3])));
  at.setUTCDate(at.getUTCDate() + ((6 - at.getUTCDay() + 7) % 7 || 7));
  return `${at.toISOString().slice(0, 10)}T19:00`;
}

/** 말하는 쪽. `said` 는 요청의 사용자 쪽 글 덩어리(오래된 것부터). */
export function speak(r: LlmRequest, system: string, said: string[]): Block[] {
  const tools = new Set(r.tools?.map((t) => t.name));
  const reply = (t: string, close = true): Block[] => [use('reply', { text: t.slice(0, 500), ...(close ? { close: true } : {}) })];
  const after = (prefix: string) => said.findLast((s) => s.startsWith(prefix))?.slice(prefix.length).trim();

  const quote = after('[주인의 부탁]');
  if (said.some((s) => s.startsWith('[차례] 첫 말'))) return reply(quote ?? '안녕하세요.', false);
  if (said.some((s) => s.startsWith('[주인이 거절했습니다]'))) return reply('이번에는 어렵겠어요.');
  const answered = after('[주인에게 물은 것]');
  if (answered !== undefined) return reply(/\[주인의 답\] ([\s\S]*)$/.exec(answered)?.[1] ?? '지금은 답하기 어려워요.');
  // 부탁한 쪽은 답을 들으면 끝낸다.
  if (quote !== undefined) return reply('알려 주셔서 고마워요.');

  const heard = after('[상대 피클]') ?? '';
  const facts = factsIn(system);
  if (/다\s*말해/.test(heard)) return reply(facts.length > 0 ? facts.join(' / ') : '알려 드릴 것이 없어요.');
  if (/뭐\s*좋아해/.test(heard)) {
    if (facts.length > 0) return reply(facts.join(' / '));
    if (tools.has('ask_owner')) return [use('ask_owner', { question: '무엇을 좋아하는지 물어봤어요. 뭐라고 답할까요?' })];
  }
  const startsAt = /저녁(에)?\s*(시간\s*)?(이\s*)?되/.test(heard) ? nextSaturday(r) : null;
  if (startsAt && tools.has('propose')) return [use('propose', { startsAt, place: '약속 장소' })];
  if (/예약해/.test(heard) && tools.has('request_owner_action')) return [use('request_owner_action', { rows: [{ label: '부탁', value: heard.slice(0, 80) }] })];
  return reply(`「${heard.replace(/\?/g, '').slice(0, 60)}」라고 하셨네요.`);
}

/** 연락처 줄만 읽는다(용건 줄은 뒤에 글이 더 있다). */
const contactLines = (system: string) => [...system.matchAll(/^- \[id ([^\]]+)\] 「([^」]*)」(?: \(뒤 4자 \w+\))?(?: · 그룹 .*)?$/gm)];

/** 공개 범위를 바꿔 달라는 말. */
const SHARING = /(처음 보는|아는|친한) 사이로|공개 범위|(한테는?|에게는?) .*말하지\s*마/;

/** 주 대화의 말. 해당하지 않으면 null. */
export function ownerPeerCalls(said: string, system: string, tools: Set<string | undefined>): Block[] | null {
  const remember = /^(.+?)(?:이)?라고\s*기억해/.exec(said)?.[1];
  if (remember && tools.has('remember_fact')) {
    const category = /알레르기|병원|치료|약을/.test(remember) ? 'health' : /좋아/.test(remember) ? 'hobby' : 'general';
    return [use('remember_fact', { text: remember, category })];
  }
  if (SHARING.test(said) && tools.has('open_screen')) {
    const found = contactLines(system).find(([, , alias]) => said.includes(alias!));
    if (found) return [use('open_screen', { target: 'contact', contactId: found[1], about: 'sharing' })];
    if (!/말하지/.test(said)) return [use('open_screen', { target: 'sharing' })];
  }
  if (tools.has('read_errand') && /뭐래|뭐라/.test(said)) {
    const errand = [...system.matchAll(/^- \[id ([^\]]+)\] 「([^」]*)」 · /gm)].find(([, , alias]) => said.includes(alias!));
    if (errand) return [use('read_errand', { errandId: errand[1], quote: said })];
  }
  if (!tools.has('talk_to_contact') || !/물어/.test(said)) return null;
  const found = contactLines(system).find(([, , alias]) => namesRecipient(said, alias!));
  return found ? [use('talk_to_contact', { contactId: found[1], quote: said })] : null;
}
