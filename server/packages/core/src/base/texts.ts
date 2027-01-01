import { autonomyName } from '@pickle/agent';
import { isAutonomyLevel } from '@pickle/protocol';
import type { PermissionCardState, TaskCardState } from '@pickle/events';
import { stoppedText, type PcStop } from '@pickle/events';
import type { VaultCardState, VaultForm } from '@pickle/vault';
import type { WireMessage, McpAddCardState } from '@pickle/protocol';

/** 자기소개 말풍선(명세 §2, 관찰 캡처 04에서 첫 조각에 있는 기능만 남김). */
export const introTexts = (userName: string): string[] => [
  `안녕하세요! 저는 단순한 어시스턴트가 아니라, 직접 일을 처리하는 ${userName}님의 에이전트예요.`,
  '저는 저만의 컴퓨터가 있어서, 웹에서 조사하고 문서로 정리하는 일을 할 수 있어요.',
];

export const CHOICE_PROMPT = '본격적으로 일을 맡기시기 전에, 제가 어디까지 알아서 해도 될까요?';

/** 3택을 고른 뒤의 확인 말풍선(관찰 캡처 10의 「좋아요! 앞으로 …」 꼴). */
export const confirmText = (choiceId: string): string | null => {
  const tail = ' 바꾸고 싶으실 때는 언제든 말씀만 해주세요.';
  switch (choiceId) {
    case 'ask_always':
      return `좋아요! 앞으로 부탁하신 일만 하고, 사이트를 바꾸거나 무언가 보내기 전에 먼저 여쭤볼게요.${tail}`;
    case 'ask_irreversible':
      return `좋아요! 앞으로 웹 조사나 문서 정리 같은 일은 제가 알아서 하고, 되돌리기 힘든 일은 꼭 먼저 여쭤볼게요.${tail}`;
    case 'ask_when_needed':
      return `좋아요! 앞으로 스스로 판단해서 일을 처리하고, 허락이 필요하다고 생각할 때만 여쭤볼게요.${tail}`;
    default:
      return null;
  }
};

export type MessageKind = WireMessage['kind'];

/** 작업 카드 문구(명세 §8): 준비 중·진행·완료·실패는 번들이 그리고, 여기는 상태 줄과 안내 말풍선만. */
export const STARTING_LABEL = '시작하는 중';

/** 작업이 실패했을 때 채팅에 남기는 안내(오류 코드별). 실패 전에 쓴 문서를 남겼으면 그 수를 덧붙인다. */
/** `untouched`: 사이트에서 누르거나 입력해 무언가 나갔을 수 있는 동작이 없었다. */
export const taskFailedText = (code: string, kept = 0, untouched = false): string => {
  const reason = code === 'model_timeout' ? modelTimeoutReason(untouched) : failedReason(code);
  return kept > 0 ? `${reason} 여기까지 쓴 문서 ${kept}개는 남겨 뒀어요.` : reason;
};

const modelTimeoutReason = (untouched: boolean): string =>
  untouched
    ? 'AI 응답이 오지 않아 중단했어요. 주문이나 전송은 하지 않았어요. 다시 부탁해 주세요.'
    : 'AI 응답이 오지 않아 중단했어요. 일부는 이미 실행됐을 수 있으니 확인한 뒤 다시 부탁해 주세요.';

const failedReason = (code: string): string => {
  switch (code) {
    case 'pc_offline':
      return 'PC 가 하루 동안 꺼져 있어 하지 못했어요. 켠 뒤에 다시 부탁해 주세요.';
    case 'stalled':
      return '작업이 5분 넘게 멈춰서 중단했어요. 다시 부탁해 주세요.';
    case 'takeover_lost':
      return '직접 하기를 기다리던 화면이 닫혔어요. 다시 부탁해 주세요';
    case 'interrupted':
      return '작업하던 중에 서버가 다시 시작되어 중단됐어요. 다시 부탁해 주세요.';
    case 'step_limit':
      return '단계가 너무 많아져서 여기서 멈췄어요. 범위를 좁혀서 다시 부탁해 주세요.';
    case 'time_limit':
      return '예약한 작업이 15분을 넘겨 여기서 멈췄어요.';
    case 'usage_over':
      return '오늘 한도를 넘어 멈췄어요';
    case 'computer_unavailable':
      return '지금은 피클의 컴퓨터를 켤 수 없어요. 잠시 뒤에 다시 부탁해 주세요.';
    case 'storage_failed':
      return '결과 문서를 보관함에 저장하지 못했어요. 잠시 뒤에 다시 부탁해 주세요.';
    case 'file_not_saved':
      return '결과 문서를 파일로 저장하지 못했어요. 범위를 나눠서 다시 부탁해 주세요.';
    case 'no_result':
      return '부탁하신 일을 끝내지 못했어요. 필요하면 다시 부탁해 주세요.';
    case 'model_unavailable':
      return '지금은 피클의 두뇌가 아직 연결되지 않았어요. 관리자에게 알려 주세요.';
    default:
      return '작업하는 중에 문제가 생겨서 멈췄어요. 다시 부탁해 주세요.';
  }
};

/** 사용자가 거절해 맡긴 일을 하지 않고 끝난 작업. 카드·이력·푸시가 같은 말을 쓴다. */
export const DECLINED_TEXT = '그만뒀어요';
/** 사용자는 그만두지 않았는데 피클이 하지 못하고 끝난 작업(없는 상품 등). */
export const UNABLE_TEXT = '하지 못했어요';
/** 컨테이너를 새로 띄워도 첫 단계를 못 했다. */
export const START_STALLED_TEXT = '컴퓨터가 멈춰서 시작하지 못했어요. 주문이나 전송은 하지 않았어요. 다시 부탁해 주세요.';

/** 답에 빠진 번호를 덧붙인다. 물으면 기록에서 답할 수 있게 완료 글에도 남긴다. */
export const withReceipts = (text: string, receipts: readonly string[]): string => {
  const missing = receipts.filter((r) => !text.includes(r.split(' ').at(-1)!));
  return missing.length > 0 ? `${text}\n\n${missing.join('\n')}` : text;
};

/** 문서는 남겼지만 부탁한 것을 다 하지 못하고 끝난 작업. */
export const PARTIAL_TEXT = '일부만 끝냈어요';
export const notDoneText = (unable?: boolean, declinedText?: string): string => (declinedText === PARTIAL_TEXT ? PARTIAL_TEXT : `${unable ? UNABLE_TEXT : DECLINED_TEXT}(하지 않음)`);

/** 마지막 답이 맡은 일을 끝내지 못했다고 말하는가. 문장 앞의 「조사가」「아직」만 본다(「배송은 아직 끝나지 않았어요」는 아니다). */
const UNFINISHED_FOREIGN =
  /(?:^|[.!?。！？\n]\s*)(?:(?:sorry,?\s+(?:but\s+)?)?(?:I (?:have not|haven['’]t|could not|couldn['’]t|did not|didn['’]t|was not able to|wasn['’]t able to|was unable to) (?:yet )?(?:finish|complete)|the (?:task|research|comparison|search) (?:is not|isn't|was not|wasn't|has not been) (?:yet )?(?:finished|completed|done))|(?:申し訳[^。\n]{0,20}、)?(?:まだ)?(?:調査|作業|比較|検索|依頼)(?:は|を|が)?(?:まだ)?(?:終わって(?:いません|おりません)|完了して(?:いません|おりません)|完了できませんでした|終えられませんでした))/i;

/** 첫 문장이 맡은 일을 끝내지 못했다고 하는가(「価格比較は、最後までできませんでした」). 뒤에 참고 금액이 있어도 같다. */
const UNFINISHED_FIRST = [
  /^[^。\n]*?(?:調査|作業|比較|検索|依頼)(?:は|を|が)?、?(?:まだ)?(?:最後まで(?:は)?)?(?:できませんでした|できていません|終えられませんでした|完了できませんでした)(?!が)/,
  /^(?:죄송\S*\s+)?[^.!?\n]{0,30}?(?:조사|작업|비교|검색)(?:를|을|는|은)?\s*끝까지\s*(?:(?:하지|해\s*내지)는?\s*)?못/,
];

/** 첫 문장이 찾던 것을 찾지 못했다고만 하는가. 뒤에 다른 결과를 잇는 문장(but·ですが·지만)은 아니다. */
const NOT_FOUND = [
  /^(?:(?:sorry|unfortunately),?\s+(?:but\s+)?)?I (?:could not|couldn['’]t|was not able to|wasn['’]t able to|was unable to) (?:find|get|confirm|compare|retrieve) (?:(?!\bbut\b|\bmail\b|\breply\b)[^.!?\n])*?\b(?:prices?|information|results?|products?|page|listings?)\b(?:(?!\bbut\b|\bmail\b|\breply\b)[^.!?\n])*(?:[.!?\n]|$)/i,
  /^(?:(?:申し訳|残念ながら)[^。、\n]{0,20}、)?(?:(?!ですが|が、|メール|返信)[^。\n])*?(?:価格|値段|情報|商品|結果)(?:(?!ですが|が、|メール|返信)[^。\n])*?(?:見つかりませんでした|確認できませんでした|取得できませんでした)(?!が)/,
  /^(?:(?:죄송\S*|아쉽게도)\s+)?(?:(?!지만|는데|메일|답장)[^.!?\n])*?(?:가격|값|정보|상품|결과)(?:(?!지만|는데|메일|답장)[^.!?\n])*?(?:찾지|확인하지|가져오지) 못했(?!지만|는데)/,
];
/** 금액을 말한 답은 다른 곳에서라도 찾은 것이다. */
const AMOUNT = /\d[\d,.]*\s*(?:원|円|달러)|[$¥€£₩]\s*\d/;

export const saysUnfinished = (answer: string): boolean =>
  UNFINISHED_FOREIGN.test(answer) ||
  UNFINISHED_FIRST.some((p) => p.test(answer.trim())) ||
  (NOT_FOUND.some((p) => p.test(answer.trim())) && !AMOUNT.test(answer)) ||
  /(?:^|[.!?\n]\s*)(?:죄송\S*\s+)?(?:(?:(?:요청|부탁|맡기)하?신\s*)?(?:조사|작업|정리|비교|검색|일)(?:는|은|를|을|이|가)?\s*(?:아직\s*)?(?:다\s*)?|아직\s*(?:다\s*)?)(?:끝나지|끝내지|마치지|마무리(?:하지|되지)|완료(?:하지|되지))(?:는|도)?\s*(?:않|못)/.test(answer);

/** 작업의 마지막 답에 결과가 없을 때 대신하는 답. */
export const NO_RESULT_TEXT = '한 일을 답으로 정리하지 못했어요. 다시 맡겨 주세요.';
/** 결과 없는 답에 한 번 다시 묻는 말. */
export const ANSWER_NOW = '(서버) 방금 답에는 맡은 일의 결과가 없습니다. 지금까지 한 것으로 결과를 답합니다. 날짜를 말하거나 다음에 할 일을 묻지 않습니다.';

export const TASK_STATUS_TEXT: Readonly<Record<string, string>> = {
  queued: '준비 중',
  provisioning: '준비 중',
  running: '진행 중',
  awaiting_permission: '허락 대기',
  succeeded: '완료',
  failed: '실패',
  interrupted: '중단',
};

/** 이력 한 줄에 넣는 작업 단계 수(같은 줄은 한 번). 넘으면 앞쪽을 줄이고 수만 적는다. */
export const RECORD_STEP_LIMIT = 12;

/** 「12/22 14:05」(한국 시간). 한국은 서머타임이 없어 UTC+9 고정이다. */
export const kstStamp = (at: Date): string => {
  const k = new Date(at.getTime() + 9 * 60 * 60_000).toISOString();
  return `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))} ${k.slice(11, 16)}`;
};

/**
 * 작업 카드를 대화 이력 한 줄로 바꾼다. 작업의 도구 호출은 따로 돈 작업 실행에만 있고 대화 이력에는 실리지 않으므로,
 * 카드에 보인 단계(「jumin.mois.go.kr 페이지를 읽었어요」 등)를 함께 적는다. 제목·상태만 넣으면 모델은 다음 차례에서
 * 어떤 페이지를 열었는지 모르고 「도구 기록이 없다」며 자기 결과를 부인했다(#124).
 */
export function taskRecordText(st: Pick<TaskCardState, 'title' | 'status' | 'steps' | 'declined' | 'unable' | 'declinedText' | 'receipts'> & { finishedAt?: string | null }): string {
  const status = st.status === 'succeeded' && st.declined ? notDoneText(st.unable, st.declinedText) : (TASK_STATUS_TEXT[st.status] ?? st.status);
  // 이 줄은 카드가 뜬 자리에 있지만 상태는 지금 값이다. 끝난 시각이 없으면 그 뒤의 「진행 중」이라는 말이 틀려 보인다(#212).
  const head = `[기록] 작업 「${st.title}」 — ${status}${st.finishedAt ? ` (${kstStamp(new Date(st.finishedAt))}에 끝남)` : ''}${st.receipts?.length ? ` · ${st.receipts.join(', ')}` : ''}`;
  const labels = [...new Set((st.steps ?? []).map((s) => s.label).filter((l) => l.length > 0))];
  if (labels.length === 0) return head;
  const shown = labels.slice(-RECORD_STEP_LIMIT);
  const more = labels.length - shown.length;
  return `${head}. 컴퓨터 도구로 한 일: ${more > 0 ? `(앞의 ${more}개 줄임) ` : ''}${shown.join(' / ')}`;
}

/**
 * 허락에 어떻게 답했는가. 버튼·채팅을 가르지 않으면 모델은 말로 바꿔 닫힌 카드를 「거절 버튼을 눌렀다」고 했다(#201).
 * 채팅 답이 선택지와 뜻이 같지 않으면(`optionLabel` 없음) 바꾸거나 조건을 단 말이다.
 */
export function answerPhrase(o: { answeredBy: string | null; answer: string; optionLabel?: string }): string {
  const said = `「${oneLineClip(o.answer, RESULT_LIMIT)}」`;
  if (o.answeredBy !== 'chat') return `버튼 답: ${said}`;
  return o.optionLabel
    ? `채팅 답(버튼은 누르지 않음): ${said} = 선택지 「${o.optionLabel}」의 뜻`
    : `채팅 답(버튼은 누르지 않음. 말로 내용을 바꾸거나 조건을 달아 카드가 닫힘): ${said}`;
}

/** 대화 이력에 넣는 허락 카드 한 줄. */
export function permissionRecordText(st: Pick<PermissionCardState, 'title' | 'status' | 'answerText' | 'answeredBy'>, optionLabel?: string, answeredAt?: Date | null): string {
  const when = answeredAt ? ` (${kstStamp(answeredAt)}에 답함)` : '';
  return `[기록] 허락 「${st.title}」 — ${st.status === 'answered' ? `${answerPhrase({ answeredBy: st.answeredBy, answer: st.answerText ?? '', optionLabel })}${when}` : '답을 기다리는 중'}`;
}

const INPUT_NAMES: Record<VaultForm, string> = { login: '로그인', code: '인증번호', card: '결제 수단', secret: '비밀 정보', access: '접근', card_site: '「처음 넣는 곳이에요」 확인', item_site: '「처음 넣는 곳이에요」 확인' };
const INPUT_STATUS: Record<VaultCardState['status'], string> = { open: '입력을 기다리는 중', done: '저장함', closed: '닫음', expired: '시간 지남' };

/** 대화 이력에 넣는 입력 카드 한 줄(셋째 조각 명세 §8). 값·아이디는 싣지 않는다. */
export const vaultRecordText = (st: Pick<VaultCardState, 'form' | 'site' | 'status'>): string =>
  `[입력 카드] ${INPUT_NAMES[st.form]}${st.site ? ` ${st.site}` : ''} — ${st.form === 'access' && st.status === 'done' ? '켰음' : INPUT_STATUS[st.status]}`;

/** 대화 이력에 넣는 MCP 연결 카드 한 줄(명세 19 §4). 주소는 싣지 않는다. */
export const mcpAddRecordText = (st: Pick<McpAddCardState, 'name' | 'status' | 'connected'>): string =>
  `[기록] MCP 서버 「${st.name}」 연결 카드 — ${st.status === 'done' || st.connected ? '연결함' : st.status === 'open' ? '「연결」을 기다리는 중' : '닫힘'}`;

/** 결과 답을 문맥에 옮길 때의 길이. */
const RESULT_LIMIT = 200;
const oneLineClip = (s: string, n: number): string => {
  const t = [...s.replace(/\s+/g, ' ').trim()];
  return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join('');
};

/** 「물을 때 자율 수준: 「…」」. 남기지 않은 옛 기록은 undefined. */
export const askedLevelText = (level: string | null | undefined): string | undefined =>
  level && isAutonomyLevel(level) ? `물을 때 자율 수준: 「${autonomyName(level)}」` : undefined;

/** 시스템 프롬프트의 「최근 허락」 한 줄. */
export function permissionOutcomeText(o: {
  title: string;
  autonomy?: string | null;
  rows: Array<{ label: string; value: string }>;
  answer: string;
  answeredBy: string | null;
  answeredAt?: Date | null;
  optionLabel?: string;
  task: string;
  status: string;
  declined: boolean;
  declinedText?: string;
  /** 답을 받은 뒤의 작업 단계 줄. */
  steps: string[];
  result?: string;
}): string {
  const rows = o.rows.map((r) => `${r.label} ${r.value}`).join(', ');
  const status = o.status === 'succeeded' && o.declined ? notDoneText(false, o.declinedText) : (TASK_STATUS_TEXT[o.status] ?? o.status);
  const asked = askedLevelText(o.autonomy);
  return [
    `「${o.title}」${rows ? `(${rows})` : ''} — ${answerPhrase(o)}${o.answeredAt ? ` (${kstStamp(o.answeredAt)}에 답함)` : ''}`,
    `작업 「${o.task}」: ${status}`,
    ...(asked ? [asked] : []),
    ...(o.steps.length > 0 ? [`답한 뒤 한 일: ${o.steps.slice(-RECORD_STEP_LIMIT).join(' / ')}`] : []),
    ...(o.result ? [`결과 답: 「${oneLineClip(o.result, RESULT_LIMIT)}」`] : []),
  ].join('. ');
}

/** 한 일 목록의 결과 답 길이. 주문 번호는 답의 뒤쪽에 있기 쉽다. */
const DONE_RESULT_LIMIT = 300;

/** 시스템 프롬프트의 「지난 24시간에 한 일」 한 줄. */
export function doneLineText(o: {
  at: Date;
  task: string;
  status: string;
  declined: boolean;
  unable?: boolean;
  declinedText?: string;
  receipts?: string[];
  finishedAt?: Date | null;
  /** 구매 허락을 쓴(결제·주문을 보낸) 때. */
  paidAt?: Date[];
  permissions: Array<{ title: string; autonomy?: string | null; status: string; answer: string; answeredBy: string | null; answeredAt?: Date | null; optionLabel?: string }>;
  result?: string;
}): string {
  const status = o.status === 'succeeded' && o.declined ? notDoneText(o.unable, o.declinedText) : (TASK_STATUS_TEXT[o.status] ?? o.status);
  return [
    `${kstStamp(o.at)}에 부탁 「${o.task}」 ${status}`,
    ...o.permissions.map((p) => `허락 「${p.title}」 ${p.status === 'answered' ? `${answerPhrase(p)}${p.answeredAt ? ` (${kstStamp(p.answeredAt)}에 답함)` : ''}` : '답을 기다리는 중'}${askedLevelText(p.autonomy) ? ` (${askedLevelText(p.autonomy)})` : ''}`),
    ...[...new Set((o.paidAt ?? []).map(kstStamp))].map((at) => `${at}에 결제·주문을 보냄`),
    ...(o.finishedAt ? [`${kstStamp(o.finishedAt)}에 끝남`] : []),
    ...(o.receipts ?? []),
    ...(o.result ? [`결과 답: 「${oneLineClip(o.result, DONE_RESULT_LIMIT)}」`] : []),
  ].join(' · ');
}

export { stoppedText, type PcStop };

export const INTERRUPTED_CALL_TEXT = '사용자가 그만두거나 바꾸라고 말해 실행하지 않았다.';

export const changeNotice = (said: readonly string[]): string =>
  [
    `[바꿔 말함] 일하는 중에 사용자가 말했다: ${said.map((s) => `「${s}」`).join(' ')}`,
    '앞서 받은 허락은 바꾼 내용에 쓰지 않는다. 이전 내용으로는 실행하지 않는다. 바꾼 내용이 허락이 필요하면 바꾼 내용으로 ask_permission 을 부른다. 이미 되돌릴 수 없게 한 일이 있으면 끝맺는 답에 그대로 말한다. 바꾼 결과 할 일이 없으면 end_declined 를 부른다.',
  ].join('\n');

export const STOP_NOTICE =
  '[그만둠] 사용자가 그만두라고 했다. 더 실행하지 않는다. 지금까지 실제로 한 일과 하지 않은 일을 사실대로 짧게 말한다. 되돌릴 수 없는 일(주문·전송 등)이 이미 됐으면 됐다고 말하고 end_declined 를 부르지 않는다. 아니면 end_declined 를 부른다.';

/** 「전부 취소해」로 함께 닫은 일들의 안내 하나. */
export const allStoppedText = (stopped: ReadonlyArray<{ title: string; actions: readonly string[]; unsent: boolean; pc?: PcStop }>): string => {
  if (stopped.length === 1) return stoppedText(stopped[0]!.title, stopped[0]!.actions, false, stopped[0]!.unsent, stopped[0]!.pc);
  // 누르거나 입력한 것이 없는 일은 제목만 모으고, 있는 일은 그 내역을 따로 적는다. 같은 줄은 수를 적어 한 번만 쓴다.
  const clean = stopped.filter((s) => s.actions.length === 0 && !s.pc);
  const rest = counted(stopped.filter((s) => s.actions.length > 0 || s.pc).map((s) => stoppedText(s.title, s.actions, false, s.unsent, s.pc))).map(([text, n]) => (n > 1 ? `${text}\n(같은 일 ${n}건)` : text));
  const titles = counted(clean.map((s) => s.title)).map(([title, n]) => `「${title}」${n > 1 ? ` ${n}건` : ''}`);
  const subject = clean.some((s) => s.title.endsWith('…')) ? `맡긴 일 ${clean.length}건은` : `${titles.join(', ')} 일은`;
  const head = clean.length > 0 ? [`${subject} 그만뒀어요. ${clean.every((s) => s.unsent) ? '주문하지 않았어요.' : '사이트에서 누르거나 입력한 것은 없어요.'}`] : [];
  return [...head, ...rest].join('\n');
};

const counted = (lines: string[]): Array<[string, number]> => [...lines.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>())];

/** 모델이 고른 처리를 서버의 안전장치가 막았을 때. */
export const cardRefusedText = (titles: string[]): string =>
  titles.length === 1
    ? `「${titles[0]}」은 아직 하지 않았어요. 카드의 버튼을 누르거나 「${titles[0]} 해 줘」라고 말씀해 주세요.`
    : `어느 것인지 이름으로 말씀해 주세요: ${titles.map((t) => `「${t}」`).join(', ')}. 아직 아무것도 바꾸지 않았어요.`;

/** 차례가 실패했는데 열린 카드나 도는 작업이 있을 때 덧붙인다. */
export const TARGETS_KEPT_TEXT = '카드와 하던 작업은 그대로예요.';

export const profileIntroRecordText = (st: { bio: string; status: string }): string =>
  `[프로필 소개 초안 카드: ${st.status === 'done' ? '프로필에 저장함' : st.status === 'dismissed' ? '닫힘' : '고르기 전'}] ${JSON.stringify(st.bio)}`;
