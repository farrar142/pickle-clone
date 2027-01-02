// 가짜 MCP(dev-mcp)를 읽고 적는 규칙(명세 18 §9): 회의록을 찾고, 그 결과를 받으면 노트를 적는다.
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';
import { textOf } from './devLlmText.js';

const ASKED = /노션에서 회의록.*적어/;
const SEARCH = 'mcp__notion__search_notes';
const ADD = 'mcp__notion__add_note';
/** 사용자가 더한 서버(명세 19 §4): 주소를 말하면 추가 카드, 「더한 서버에서 회의록 찾아/적어」면 그 서버의 도구. */
const SPOKEN = /(https?:\/\/[A-Za-z0-9.:-]+\/[A-Za-z0-9._/-]*mcp|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\/[A-Za-z0-9._/-]*mcp)/;
const USER_ASKED = /더한 서버에서 회의록.*(찾아|적어)/;
const USER_TOOL = /^mcp__u-[a-z0-9]+__(search_notes|add_note)$/;
/** 채팅에서 잇고 끊기(명세 23). */
const APPROVED = /했어|승인/;
const REMOVE = /연결을? ?끊|저장한 설정/;
/** 채팅에 적은 키는 쓰지 않고, 저장한 비밀 정보로 연결하자는 말에는 그 항목을 고른 카드를 올린다. */
const TYPED_KEY = /키는 sk-/;
const SAVED_KEY = /비밀 (값|정보)에 (넣어 둔|저장한).*연결/;
/** 서버의 설명을 읽는 모델(도구 없음)의 답. */
const EXPLAIN = '자료는 어느 서버의 도구 이름과 설명';
const EXPLAINED: Record<string, string> = { search_notes: '회의록을 찾아요', add_note: '노트를 적어요' };
/** 이름만 말한 연결(명세 23 §3). 「연결 추가」의 말에는 되묻고, 답한 이름은 찾고 사이트 주소는 연결한다. 이름은 앱의 소개 화면(명세 25 §5)이 보내는 한글 이름도 받는다. */
const ADD_ASKED = '내가 쓰는 서비스를 연결하고 싶어';
const ASK_WHAT = '어떤 앱이나 서비스, 웹사이트를 연결할까요? 연결 목록에 없는 사이트라도 로그인해서 쓰시는 곳이면 알려 주시면 돼요.';
const NAMED = /^(?:([A-Za-z0-9.가-힣-]+)\s*연결해 줘|(.+?)\s*연결하고 싶어)[.!]?$/;
const HOST = /[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const AGREED = /^(응|네|그래|좋아)|남겨/;
/** 찾기 작업의 시스템 프롬프트. 가짜 모델은 찾아보지 않고 못 찾았다고 알린다. */
const FINDING = '웹에서 한 서비스의 공식 MCP 서버 주소를 찾는다';

export const mcpRules: FeatureRule = (r, said, system, tools): Block[] | null => {
  if (system.startsWith(EXPLAIN)) {
    const names = [...textOf(r.messages.at(-1)?.content ?? '').matchAll(/"name":"([^"]+)"/g)].map((m) => m[1]!);
    return [{ type: 'text', text: JSON.stringify(Object.fromEntries(names.map((n) => [n, EXPLAINED[n] ?? `${n} 도구`]))) }];
  }
  if (system.startsWith(FINDING)) return [{ type: 'tool_use', name: 'report_mcp_address', input: { urls: [] } }];
  const last = r.messages.at(-1)?.content;
  const heard = Array.isArray(last) && last.some((b) => b.type === 'tool_result');
  const before = textOf(r.messages.findLast((m) => m.role === 'assistant')?.content ?? '');
  const address = SPOKEN.exec(said)?.[1];
  const addressAsked = before.includes('사이트 주소를 알려 주세요');
  if (!heard && tools.has('find_mcp_server')) {
    if (said.startsWith(ADD_ASKED)) return [{ type: 'text', text: ASK_WHAT }];
    if (before.includes('연결 요청을 남겨 둘까요') && AGREED.test(said) && tools.has('request_service')) return [{ type: 'tool_use', name: 'request_service', input: {} }];
    const asked = before.includes('어떤 앱이나 서비스') || addressAsked;
    const named = NAMED.exec(said);
    const name = named?.[1] ?? named?.[2] ?? (asked ? said.replace(/\s*(이요|이야|요)?[.!]?$/, '') : null);
    // 전체 주소를 말했으면 이름이 아니다: 아래의 주소 규칙이 그 주소를 그대로 넘긴다.
    if (name && !address) {
      const host = HOST.exec(name)?.[0];
      if (host && tools.has('add_mcp_server')) return [{ type: 'tool_use', name: 'add_mcp_server', input: { url: host } }];
      return [{ type: 'tool_use', name: 'find_mcp_server', input: { name, quote: said } }];
    }
  }
  if (APPROVED.test(said) && tools.has('check_mcp_connection')) return [{ type: 'tool_use', name: 'check_mcp_connection', input: {} }];
  if (REMOVE.test(said) && tools.has('remove_mcp_server')) return [{ type: 'tool_use', name: 'remove_mcp_server', input: { quote: said } }];
  if (TYPED_KEY.test(said)) return [{ type: 'text', text: '채팅에 적은 키는 쓰지 않아요. 연결 카드의 키 칸에 넣어 주세요.' }];
  if (SAVED_KEY.test(said)) {
    if (address && tools.has('add_mcp_server')) return [{ type: 'tool_use', name: 'add_mcp_server', input: { url: address, saved: true } }];
    if (tools.has('use_saved_key')) return [{ type: 'tool_use', name: 'use_saved_key', input: {} }];
  }
  if (address && (addressAsked || /연결|붙여/.test(said)) && tools.has('add_mcp_server')) return [{ type: 'tool_use', name: 'add_mcp_server', input: { url: address } }];
  const asked = USER_ASKED.exec(said)?.[1];
  if (asked) {
    const suffix = asked === '적어' ? '__add_note' : '__search_notes';
    const name = [...tools].find((t) => USER_TOOL.test(t) && t.endsWith(suffix));
    if (name) return [{ type: 'tool_use', name, input: asked === '적어' ? { title: '오늘 한 일', text: '10시 회의에서 출시 날짜를 정했다.' } : { query: '회의' } }];
  }
  if (ASKED.test(said) && tools.has(SEARCH)) return [{ type: 'tool_use', name: SEARCH, input: { query: '회의록' } }];
  if (!Array.isArray(last)) return null;
  // 실패한 결과를 성공처럼 답하지 않는다.
  const errored = last.some((b) => b.type === 'tool_result' && b.is_error);
  const done = new Set(last.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id));
  const answered = r.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_use' && done.has(b.id)).map((b) => b.name);
  if (answered.some((name) => USER_TOOL.test(String(name)))) return [{ type: 'text', text: errored ? '하지 못했어요.' : '서버에서 확인했어요.' }];
  if (errored && answered.includes('add_mcp_server')) return [{ type: 'text', text: '그 주소는 연결할 수 없어요. https 주소를 알려 주세요.' }];
  if (answered.includes('request_service')) return [{ type: 'text', text: '연결 요청을 남겼어요.' }];
  if (answered.includes('check_mcp_connection')) {
    const connected = last.some((b) => b.type === 'tool_result' && JSON.stringify(b.content).includes('연결됨'));
    return [{ type: 'text', text: connected ? '연결됐어요.' : '아직이에요.' }];
  }
  if (answered.includes('remove_mcp_server')) return [{ type: 'text', text: '지웠어요. 비밀 정보에 저장한 값은 그대로 있어요.' }];
  if (answered.includes(ADD)) return [{ type: 'text', text: '노션에 적었어요.' }];
  if (answered.includes(SEARCH) && tools.has(ADD)) return [{ type: 'tool_use', name: ADD, input: { title: '오늘 한 일', text: '10시 회의에서 출시 날짜를 정했다.' } }];
  return null;
};
