// 서버가 모델에 붙이는 표시(「[지금]」·「[기록]」)와 그것을 흉내 낸 「[시스템 알림]」은 답으로 내지 않는다(명세 11 §4).
// 서버 안의 작업 폴더 경로도 내지 않는다: 파일 이름만 남긴다.

const MARK = /^[\s*_>「"'(]*\[\s*(지금|기록|시스템[^\]\n]{0,10})\s*\]/;
/** 아직 표시인지 알 수 없는 앞부분. */
const PARTIAL = /^[\s*_>「"'(]*(\[[^\]\n]{0,14})?$/;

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

/** 묻지 않은 날짜 인사를 첫머리에서 뺀다. 남는 말이 없으면 그대로 둔다. */
function withoutDateGreeting(text: string, said: string): string {
  if (ASKS_DATE.test(said)) return text;
  return DATE_GREETINGS.reduce((t, greeting) => t.replace(greeting, '') || t, text);
}

export function withoutInternalMarks(spoken: string, said: string, answered: boolean): string {
  const text = withoutDateGreeting(withoutNowSentence(withoutServerPaths(spoken, said), said), said);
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
    if (leaked(held, said)) state = 'drop';
    else if (held.includes('\n') || !PARTIAL.test(held)) state = 'pass';
    else return;
    const chunk = held;
    held = '';
    push(chunk);
  };
  return {
    push,
    end() {
      out(held);
      held = '';
      if (!emitted && MARK.exec(dropped)?.[1] === '지금') out(bare(dropped));
      paths.end();
      dropped = '';
      state = 'start';
    },
  };
}
