// 서버가 모델에 붙이는 표시(「[지금]」·「[기록]」)와 그것을 흉내 낸 「[시스템 알림]」은 답으로 내지 않는다(명세 11 §4).
// 서버 안의 작업 폴더 경로도 내지 않는다: 파일 이름만 남긴다.

import { languageOf } from '@pickle/protocol';

const MARK = /^[\s*_>「"'(]*\[\s*(지금|기록|시스템[^\]\n]{0,10})\s*\]/;
/** 아직 표시인지 알 수 없는 앞부분. */
const PARTIAL = /^[\s*_>「"'(]*(\[[^\]\n]{0,14})?$/;

/** 「[기록 없음]」처럼 모델이 「[기록]」을 흉내 낸 줄 머리 표시. 뒤의 글은 답이라 표시만 뗀다. 링크의 글은 아니다. */
const COPIED_RECORD = /^[ \t*_>「"'(]*(\[[ \t]*기록[ \t·:\-—][^\]\n]{0,16}\])[*_」"')]*(?![(:[])[ \t]*/;
const COPIED_RECORD_LINES = new RegExp(`${COPIED_RECORD.source}(?:\\n|$)?`, 'gm');

const withoutCopiedRecords = (text: string, said: string): string => text.replace(COPIED_RECORD_LINES, (all, tag: string) => (said.includes(tag) ? all : ''));

/** 사용자가 스스로 적은 표시는 답에서 지우지 않는다. */
const leaked = (text: string, said: string): string | null => {
  const name = MARK.exec(text)?.[1];
  return name && !said.includes(`[${name}]`) ? name : null;
};

const ASKS_TIME = /몇\s*시|몇\s*일|며칠|요일|날짜|시각|시간|오늘|\b(?:time|date|day|today|tomorrow)\b|何時|何日|曜日|日付|時刻|時間|今日/i;
/** 「지금은 …시 …분이에요」뿐인 문장. 시각으로 다른 말을 하는 문장은 걸리지 않는다. */
const NOW_SENTENCE = /(?<=^|[.!?…\n])[ \t]*(?:참고로\s*)?(?:지금\s*(?:시각|시간)은|현재\s*(?:시각|시간)은|지금은|현재는?)\s*(?:(?:\d{4}년\s*)?\d{1,2}월\s*\d{1,2}일\s*)?(?:\(?[월화수목금토일](?:요일)?\)?\s+)?(?:(?:오전|오후|아침|저녁|밤|새벽)\s*)?(?:\d{1,2}:\d{2}|\d{1,2}시(?:\s*\d{1,2}분)?)\s*(?:\((?:한국\s*시간|KST)\))?\s*(?:이에요|예요|입니다|이네요|네요)[.!]?/g;

/** 일본어·영어로 현재 시각만 말한 답. */
const NOW_ONLY_FOREIGN = /^(?:(?:現在(?:の(?:時刻|時間|日時))?|今(?:の時刻|の時間)?)は[^。\n]*\d{1,2}(?::\d{2}|時(?:\s*\d{1,2}分)?)[^。\n]*です(?:ね)?[。.]?|(?:right now,? it(?:'s| is)|it(?:'s| is)(?: currently| now)?|the (?:current )?(?:date and )?time is)\b[^.!?\n]*\d{1,2}:\d{2}[^!?\n]{0,60}[.!]?)$/i;

/** 묻지 않았는데 답이 현재 시각뿐인가. 모델이 서버가 붙인 「[지금]」 줄에 답한 것이다. */
export function onlyNowSentence(text: string, said: string): boolean {
  const answer = text.trim();
  if (!answer || ASKS_TIME.test(said)) return false;
  return NOW_ONLY_FOREIGN.test(answer) || !answer.replace(NOW_SENTENCE, '').trim();
}

/** 묻지 않았는데 붙인 현재 시각 문장을 뗀다. 그 문장뿐인 답은 그대로 둔다. */
function withoutNowSentence(text: string, said: string): string {
  if (ASKS_TIME.test(said)) return text;
  const rest = text.replace(NOW_SENTENCE, '');
  return rest === text || !rest.trim() ? text : rest.replace(/\n{3,}/g, '\n\n').trim();
}

/** 날짜·요일·시각을 적은 토막. */
const DATE_WORDS =
  /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:jan|feb|mar|apr|may|june?|july?|aug|sep(?:t)?|oct|nov|dec)(?:[a-z]*)\.? \d{1,2}(?:st|nd|rd|th)?\b|\b\d{4}\b|\b\d{1,2}:\d{2}\b|\d{4}[年년]|\d{1,2}\s*[月월]\s*\d{1,2}\s*[日일]|[（(]\s*[月火水木金土日월화수목금토](?:曜日?|요일)?\s*[）)]|[月火水木金土日]曜日|[월화수목금토일]요일/gi;
/** 받아 적는 말에 쓰는 낱말. 이것과 날짜뿐인 문장은 맡은 일을 말하지 않는다. */
const FILLER =
  /\b(?:thanks?|you|for|the|i|have|see|now|got|it|it['’]s|noted|understood|okay|ok|so|that|today(?:['’]s)?|current|is|as|and|date|time|information|info|sharing|providing|confirming|in|korea|seoul)\b|今日|本日|日付|現在|韓国|ありがとう(?:ございます)?|承知(?:しました|いたしました)|(?:分|わ)かりました|です|ですね|よね|は|の|ね|오늘|날짜|지금|알려 ?주셔서|감사합니다|고마워요|고맙습니다|알겠(?:습니다|어요)|확인했(?:습니다|어요)|이네요|이에요|예요|입니다|이군요|은|는/gi;
/** 다음에 무엇을 할지 되묻는 말. 맡은 일을 가리키지 않는다. */
const WHAT_NEXT =
  /\bwhat (?:would you like|do you want|should i|can i)\b[^?]*\b(?:do|help)\b|\bhow (?:can|may) i (?:help|assist)\b|(?:何|なに)を(?:しましょう|すれば|お手伝い|いたしましょう)|どうしま(?:すか|しょうか)|(?:무엇을|뭘|어떤 것을) (?:도와|해 ?드|할)|어떻게 도와/i;

/**
 * 맡은 일의 결과가 하나도 없는 답인가: 문장마다 오늘 날짜를 받아 적거나 다음에 할 일을 묻기만 한다.
 * 날짜를 물은 일에는 날짜가 답이다.
 */
export function noResultAnswer(text: string, said: string, now: Date): boolean {
  if (ASKS_TIME.test(said) || ASKS_DATE.test(said)) return false;
  const day = new Date(now.getTime() + 9 * 60 * 60_000);
  const [m, d] = [day.getUTCMonth() + 1, day.getUTCDate()];
  const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'][m - 1]!;
  const today = new RegExp(`\\b${month}[a-z]*\\.? ${d}\\b|(?<!\\d)${m}\\s*[月월]\\s*${d}\\s*[日일]|today['’]s date|the current date|日付|날짜`, 'i');
  let chatter = false;
  for (const sentence of text.split(/(?<=[.!?…。！？])\s*|\n+/).filter((s) => /[\p{L}\p{N}]/u.test(s))) {
    const rest = sentence.replace(DATE_WORDS, ' ');
    if (WHAT_NEXT.test(sentence) && !/\d/.test(rest)) chatter = true;
    else if (/[\p{L}\p{N}]/u.test(rest.replace(FILLER, ' '))) return false;
    else chatter ||= today.test(sentence);
  }
  return chatter;
}

/** 답 앞에 모델이 덧붙인 「[…]」 표식. 번호(「[1]」)와 링크의 글은 표식이 아니다. 한국어 말에는 「[공지]」처럼 글의 일부일 수 있어 둔다. */
const TAG = /^\s*\[(?![^\]\n]*\d)([^\]\n]{1,12})\](?![(:[])\s*/;

function withoutTag(text: string, said: string): string {
  const tag = TAG.exec(text);
  return tag && languageOf(said) !== 'ko' && !MARK.test(text) && !said.includes(`[${tag[1]}]`) ? text.slice(tag[0].length) || text : text;
}

const ROOT = '/workspace';
/** `/workspace/tasks/{id}/` 같은 폴더 경로. 첫 묶음은 뒤에 파일 이름이 이어지는 `/` 다. 주소(`…com/workspace`)는 아니다. */
const SERVER_PATH = /(?<![A-Za-z0-9.:/_~-])\/workspace(?![A-Za-z0-9_-])(?:\/tasks(?![A-Za-z0-9_.-])(?:\/[A-Za-z0-9_{}-]+(?![A-Za-z0-9_.{}-]))?)?(?:\/[^\s/`'"]+(?=\/))*(?:(\/)(?=[^\s`'"*)\]}.,])|\/)?/g;

function withoutServerPaths(text: string, said: string): string {
  if (said.includes(ROOT)) return text;
  return text.replace(SERVER_PATH, (_path, file: string | undefined) => (file ? '' : '작업 공간'));
}

/** 흘려 내는 글의 [withoutServerPaths]: 경로일 수 있는 곳부터는 줄이 끝날 때까지 잡아 둔다. */
function serverPathGate(said: string, emit: (chunk: string) => void): { push(chunk: string): void; end(): void } {
  let held = '';
  /** 앞서 낸 마지막 글자. 주소 안의 `/workspace` 를 가린다. */
  let before = '';
  const flush = (length: number) => {
    const chunk = withoutServerPaths(before + held.slice(0, length), said).slice(before.length);
    if (length > 0) before = held[length - 1]!;
    held = held.slice(length);
    if (chunk) emit(chunk);
  };
  const push = (chunk: string): void => {
    held += chunk;
    for (;;) {
      const at = held.indexOf(ROOT);
      if (at < 0) {
        let tail = Math.min(held.length, ROOT.length - 1);
        while (tail > 0 && !ROOT.startsWith(held.slice(-tail))) tail -= 1;
        return flush(held.length - tail);
      }
      const newline = held.indexOf('\n', at);
      if (newline < 0) return flush(at);
      flush(newline + 1);
    }
  };
  return {
    push,
    end() {
      flush(held.length);
      before = '';
    },
  };
}

const bare = (text: string): string => text.replace(MARK, '').trim();

/**
 * 내부 표시로 시작하는 답을 뺀다. 말풍선이 이미 답했으면([answered]) 통째로, 아니면 표시가 붙은 문단만 뺀다.
 * 시각을 물은 답처럼 「[지금]」 문단뿐이면 표시만 떼고 낸다.
 */
/** 날짜 줄에 대답한 첫마디. */
const DATE_GREETINGS = [
  /^\s*thank(?:s| you)[,!.]? (?:for (?:sharing |providing |confirming |giving me )?(?:today['’]s |the |the current )?(?:date|time)(?: and time)?(?: info(?:rmation)?)?|i (?:now )?(?:have|see|got|know) (?:today['’]s|the current) date(?: and time)?)[.!]\s*(?:(?:so,? )?(?:it['’]s|today is) (?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day[^.!\n]*[.!]\s*)?/i,
  /^\s*(?:今日|本日)は\s*\d{1,2}月\s*\d{1,2}日\s*(?:[（(][月火水木金土日](?:曜日?)?[）)])?\s*(?:です(?:ね|よね)?)?[。！]\s*/,
];
const ASKS_DATE = /날짜|며칠|요일|몇 ?월|date|what day|何日|曜日|日付/i;

/** 작은 모델은 일본어에서 「ピクル」를 「ピクルス」(절임)로 쓴다. 사람의 피클·기능을 가리키는 자리만 고친다. */
const withPickleName = (text: string): string => text.replace(/(?<=さん(?:の)?)ピクルス|ピクルス(?=に(?:聞|伝|尋)|の(?:連絡先|ユーザー)|ユーザー|アプリ|を使)/g, 'ピクル');

/** 묻지 않은 날짜 인사를 첫머리에서 뺀다. 남는 말이 없으면 그대로 둔다. */
function withoutDateGreeting(text: string, said: string): string {
  if (ASKS_DATE.test(said)) return text;
  return DATE_GREETINGS.reduce((t, greeting) => t.replace(greeting, '') || t, text);
}

export function withoutInternalMarks(spoken: string, said: string, answered: boolean): string {
  const text = withPickleName(withoutTag(withoutDateGreeting(withoutNowSentence(withoutServerPaths(withoutCopiedRecords(spoken, said), said), said), said), said));
  const name = leaked(text, said);
  if (!name) return text;
  if (answered) return '';
  const rest = text.split(/\n\s*\n/).filter((p) => !leaked(p, said));
  if (rest.length > 0) return rest.join('\n\n').trim();
  return name === '지금' ? bare(text) : '';
}

/** 흘려 내는 글의 [withoutInternalMarks]: 표시로 시작하는 줄은 내지 않는다. 앞부분은 표시가 아닌 것을 알 때까지 잡아 둔다. */
export function internalMarkGate(said: string, emit: (chunk: string) => void): { push(delta: string): void; end(): void } {
  let held = '';
  let state: 'start' | 'pass' | 'drop' = 'start';
  let dropped = '';
  let emitted = false;
  const paths = serverPathGate(said, emit);
  const out = (chunk: string) => {
    if (!chunk) return;
    emitted ||= chunk.trim() !== '';
    paths.push(chunk);
  };
  const push = (delta: string): void => {
    const newline = delta.indexOf('\n');
    if (state === 'pass') {
      if (newline < 0) return out(delta);
      out(delta.slice(0, newline + 1));
      state = 'start';
      return push(delta.slice(newline + 1));
    }
    if (state === 'drop') {
      dropped += newline < 0 ? delta : delta.slice(0, newline);
      if (newline < 0) return;
      state = 'start';
      return push(delta.slice(newline + 1));
    }
    held += delta;
    const copied = COPIED_RECORD.exec(held);
    if (copied && !said.includes(copied[1]!)) {
      // 링크의 글인지는 다음 글자를 봐야 안다.
      if (copied[0].length === held.length) return;
      const rest = held.slice(copied[0].length).replace(/^\n/, '');
      held = '';
      return push(rest);
    }
    if (leaked(held, said)) state = 'drop';
    // 「[…]」 뒤에 무엇이 오는지 알아야 표식인지 링크의 글인지 안다.
    else if (held.includes('\n') || (!PARTIAL.test(held) && !(!emitted && TAG.exec(held)?.[0].trim() === held.trim()))) state = 'pass';
    else return;
    const chunk = emitted || state === 'drop' ? held : withoutTag(held, said);
    held = '';
    push(chunk);
  };
  return {
    push,
    end() {
      out(withoutCopiedRecords(held, said));
      held = '';
      if (!emitted && MARK.exec(dropped)?.[1] === '지금') out(bare(dropped));
      paths.end();
      dropped = '';
      state = 'start';
    },
  };
}
