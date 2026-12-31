// add_event 규칙(#474). `일정에 치과 넣어 줘`, `그 예약 메일 일정에 넣어 줘`, 메일에서 일정을 뽑는 읽는 모델.
// 고치기·지우기·초대 응답(명세 21 §7): `치과 일정 지워 줘`, `치과 일정 내일 오후 4시로 옮겨 줘`, `치과 초대 수락해 줘`.
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';

const FROM_MAIL = /메일.*일정에 (좀 )?넣어 ?줘/;
const ADD = /일정에 (.+?) (좀 )?넣어 ?줘/;

const REMOVE = /(.+?) 일정 (좀 )?지워 ?줘/;
const MOVE = /(.+?) 일정 내일 (오전|오후)? ?(\d{1,2})시로 (옮겨|바꿔) ?줘/;
const INVITE = /(.+?) 초대 (수락|거절|미정)(으로 답)?해 ?줘/;
const RESPONSES = { 수락: 'accept', 거절: 'decline', 미정: 'tentative' } as const;

// 메일 바꾸기(명세 21 §7): `회의 안건 메일 보관해 줘`, `광고 메일 지워 줘`, `회의 안건 메일에 업무 라벨 붙여 줘`.
const MAIL_FILE = /(.+?) 메일 (첨부|붙은 파일) (좀 )?(읽어|요약해|가져와) ?줘/;
const MAIL_LABEL = /(.+?) 메일에 (.+?) 라벨 (좀 )?(붙여|떼) ?줘/;
const MAIL = /(.+?) 메일 (좀 )?(보관해|지워|휴지통에 버려|읽음으로 표시해|별표 붙여) ?줘/;
const MAIL_ACTION = { 보관해: 'archive', 지워: 'trash', '휴지통에 버려': 'trash', '읽음으로 표시해': 'read', '별표 붙여': 'star' } as const;

const use = (name: string, input: Record<string, unknown>): Block[] => [{ type: 'tool_use', name, input }];

/** 서버가 붙인 「[지금]」 줄의 다음 날짜. */
function tomorrow(from: string): string | null {
  const m = [...from.matchAll(/\[지금\] (\d{4})년 (\d{1,2})월 (\d{1,2})일/g)].at(-1);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1)).toISOString().slice(0, 10) : null;
}

export const addEventRules: FeatureRule = (r, said, system, tools) => {
  if (system.startsWith('너는 사용자의 메일에서 캘린더에 넣을 일정')) {
    // 첫 메일의 제목으로 내일 15시 일정을 낸다.
    const title = /제목: ([^\n\\]+)/.exec(JSON.stringify(r.messages))?.[1]?.replace(/[「」"]/g, '');
    const date = tomorrow(system);
    return [{ type: 'text', text: JSON.stringify(title && date ? { mail: 1, title, start: `${date}T15:00`, place: '3층 회의실' } : {}) }];
  }
  if (FROM_MAIL.test(said) && tools.has('look_up')) return use('look_up', { kind: 'mail', purpose: 'add_event' });
  const remove = REMOVE.exec(said);
  if (remove && tools.has('delete_event')) return use('delete_event', { quote: remove[0], query: remove[1] });
  const move = MOVE.exec(said);
  if (move && tools.has('change_event')) {
    const date = tomorrow(JSON.stringify(r.messages));
    const hour = (Number(move[3]) % 12) + (move[2] === '오전' ? 0 : 12);
    return date ? use('change_event', { quote: move[0], query: move[1], start: `${date}T${String(hour).padStart(2, '0')}:00` }) : null;
  }
  const invite = INVITE.exec(said);
  if (invite && tools.has('respond_invite')) return use('respond_invite', { quote: invite[0], query: invite[1], response: RESPONSES[invite[2] as keyof typeof RESPONSES] });
  const file = MAIL_FILE.exec(said);
  if (file && tools.has('mail_file')) return use('mail_file', { action: file[4] === '가져와' ? 'save' : 'read', subject: file[1], question: file[0] });
  const labeled = MAIL_LABEL.exec(said);
  if (labeled && tools.has('change_mail')) return use('change_mail', { quote: labeled[0], action: labeled[4] === '떼' ? 'label_remove' : 'label_add', label: labeled[2], subject: labeled[1] });
  const mail = MAIL.exec(said);
  if (mail && tools.has('change_mail')) return use('change_mail', { quote: mail[0], action: MAIL_ACTION[mail[3] as keyof typeof MAIL_ACTION], subject: mail[1] });
  const add = ADD.exec(said);
  if (!add) return null;
  if (tools.has('add_event')) {
    const date = tomorrow(JSON.stringify(r.messages));
    return date ? use('add_event', { quote: add[0], title: add[1], start: `${date}T15:00` }) : null;
  }
  return tools.has('request_connection') ? use('request_connection', { service: 'calendar' }) : null;
};
