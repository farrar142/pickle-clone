import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

/** 작업의 모델이 진행 알림의 구간(명세 20 §4)을 알리는 도구. 작업 단계로 남기지 않는다. */
export const REPORT_PROGRESS = 'report_progress';

/** 작업에만 준다(대화 차례에는 없다). */
export function progressToolSet(): ToolSet {
  return {
    [REPORT_PROGRESS]: tool({
      description: '작업 진행 알림에 보일 큰 단계를 알린다. 알림에는 단계 이름이 아니라 단계 수만큼의 구간만 보인다. 단계가 둘 이상 걸리는 일이면 처음 움직일 때 plan 으로 2~5개의 큰 단계를 선언한다. 한 번에 끝나는 일에는 부르지 않는다. 로그인한 뒤 화면 한두 곳을 읽고 답하는 조회도 한 번에 끝나는 일이고, 로그인은 단계로 세지 않는다. 단계가 실제로 끝난 것을 화면에서 확인한 뒤에만 done 으로 알린다. 클릭·페이지마다 알리지 않는다. 할 일이 바뀌면 아직 안 끝난 단계를 plan 으로 다시 선언한다. done 은 지금까지 끝난 단계의 총수다. 다른 도구와 함께 부를 수 있다.',
      inputSchema: obj({ plan: { type: 'array', description: '아직 안 끝난 큰 단계의 이름', items: { type: 'string' } }, done: { type: 'integer', description: '지금까지 끝난 단계의 총수' } }, []),
    }),
  };
}
