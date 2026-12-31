import { tool, type ModelMessage, type ToolSet } from 'ai';
import { obj } from './tools.js';

/** 작업의 모델이 진행 알림의 구간(명세 20 §4)을 알리는 도구. 작업 단계로 남기지 않는다. */
export const REPORT_PROGRESS = 'report_progress';

/**
 * 작업의 시스템 안내문에 싣는다. 도구 설명만으로는 모델이 부르지 않는다.
 * 작업의 첫 호출은 대화 차례가 연 페이지 뒤라 「처음」이 언제인지 적는다.
 */
export const PROGRESS_GUIDE = [
  `- 진행 단계(${REPORT_PROGRESS}): 맡은 일이 둘 이상의 덩어리면(여러 곳·여러 페이지를 돌아 모으기, 여러 개를 찾아 비교하기, 담고 나서 확인하고 정리하기, 조사하고 나서 문서 만들기) 아직 선언하지 않았으면 지금 응답에서 plan 으로 2~5개의 큰 단계를 선언한다. 대화에서 첫 페이지를 이미 열었어도 선언한다.`,
  `- 선언한 뒤에는 다음 단계의 일로 넘어가는 응답마다 ${REPORT_PROGRESS}({done}) 를 함께 넣는다. done 은 지금까지 끝난 단계의 총수다. 예: 1단계의 결과를 읽고 2단계의 주소를 여는 응답은 browser_open 과 ${REPORT_PROGRESS}({done: 1}), 문서를 쓰는 응답은 file_write 와 ${REPORT_PROGRESS}({done: 앞 단계까지}). plan 은 할 일이 바뀔 때만 다시 보낸다.`,
  `- 끝난 단계를 모아 두었다가 나중에 한꺼번에 알리지 않는다. 마지막 단계도 남은 도구(문서 쓰기 등)를 부르는 응답에서 그때까지 끝난 수를 알린다.`,
  `- ${REPORT_PROGRESS} 는 늘 다른 도구와 같은 응답에서 함께 부르고 이것만 따로 부르지 않는다. 카드를 띄우는 도구와 함께여도 된다.`,
  '- 한 곳을 열어 읽고 답하는 일, 로그인한 뒤 화면 한두 곳을 읽고 답하는 조회는 한 번에 끝나는 일이라 부르지 않는다.',
].join('\n');

/** 작업에만 준다(대화 차례에는 없다). */
export function progressToolSet(): ToolSet {
  return {
    [REPORT_PROGRESS]: tool({
      description: '작업 진행 알림에 보일 큰 단계를 알린다. 알림에는 단계 이름이 아니라 단계 수만큼의 구간만 보인다. 단계가 둘 이상 걸리는 일이면 처음 움직일 때 plan 으로 2~5개의 큰 단계를 선언한다. 한 번에 끝나는 일에는 부르지 않는다. 로그인한 뒤 화면 한두 곳을 읽고 답하는 조회도 한 번에 끝나는 일이고, 로그인은 단계로 세지 않는다. 단계의 결과를 확인하면 바로 다음 응답에서 done 으로 알리고 모아 두지 않는다. 끝나지 않은 단계는 알리지 않는다. 클릭·페이지마다 부르지 않는다. 할 일이 바뀌면 아직 안 끝난 단계를 plan 으로 다시 선언한다. done 은 지금까지 끝난 단계의 총수다. 다른 도구와 함께 부를 수 있다.',
      inputSchema: obj({ plan: { type: 'array', description: '아직 안 끝난 큰 단계의 이름', items: { type: 'string' } }, done: { type: 'integer', description: '지금까지 끝난 단계의 총수' } }, []),
    }),
  };
}

/** 단계를 나눠 놓고 done 없이 이만큼 도구를 부르면 한 번 일러 준다. */
export const PROGRESS_NUDGE_AFTER = 4;
export const PROGRESS_NUDGE = `[시스템 안내] 끝난 단계가 있으면 ${REPORT_PROGRESS} 의 done 으로 알려라. 다음에 부르는 도구와 같은 응답에 넣고, 끝난 단계가 없으면 그냥 이어 간다.`;

/**
 * 방금 받은 도구 결과에 덧붙일 안내. 이력만 보고 정해서 대기를 건너도 같고, 알림 없이 이어진 한 구간에 한 번만 나온다.
 */
export function progressNudge(messages: ModelMessage[]): string | null {
  const last = messages.findLastIndex((m) => m.role === 'tool');
  if (last < 0 || messages.slice(last + 1).some((m) => m.role === 'assistant')) return null;
  let left = false;
  let since = 0;
  let before = 0;
  for (const [at, m] of messages.entries()) {
    if (m.role !== 'tool') continue;
    if (at === last) before = since;
    for (const part of m.content) {
      if (part.type !== 'tool-result') continue;
      if (part.toolName !== REPORT_PROGRESS) {
        since += 1;
        continue;
      }
      since = before = 0;
      const said = part.output.type === 'text' ? /(\d+)단계 중 (\d+)단계 끝/.exec(part.output.value) : null;
      if (said) left = Number(said[2]) < Number(said[1]);
    }
  }
  return left && since >= PROGRESS_NUDGE_AFTER && before < PROGRESS_NUDGE_AFTER ? PROGRESS_NUDGE : null;
}
