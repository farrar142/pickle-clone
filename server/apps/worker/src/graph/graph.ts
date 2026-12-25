/**
 * 작업 루프의 그래프. 노드는 loop 엔진의 단계 함수를 그대로 부르고, 단계가 낸 다음 단계로 간다.
 * 사람을 기다리는 길은 단계(카드 준비) → pause(`interrupt()` 뒤 답을 잇는다)로 나눈다: 노드는 처음부터 다시 돈다.
 */
import { Annotation, Command, END, START, StateGraph, interrupt, type BaseCheckpointSaver } from '@langchain/langgraph';
import type { Desk } from '../loop/desk.js';
import { finish } from '../loop/finish.js';
import type { Pause } from '../loop/pause.js';
import { restoreRest } from '../loop/restore.js';
import { route, type Step } from '../loop/route.js';
import { CHANNELS, channelsOf, type State } from '../loop/state.js';
import { think } from '../loop/think.js';
import { tools } from '../loop/tool.js';
import { ask, takeover } from '../loop/wait.js';

/** 이번 job 에서만 사는 것. */
export interface Job {
  pause?: Pause;
  /** 방금 열려던 대기가 한도로 거절됐다. */
  limit?: boolean;
  /** 컨테이너를 쥔 채 받은 답을 잇는 것. */
  continuation?: () => Promise<Step>;
  /** finish·end_job 을 지났다. */
  exited?: boolean;
  /** 노드 안에서 난 오류. 그 밖의 오류는 라이브러리의 것이다. */
  error?: { e: unknown };
}

/** `pause` 를 다시 잇는 값: 연 요청이거나, 열 수 없었던 까닭이다. */
export type Resume = { requestId: string } | { refused: string };

export const NODES = ['enter', 'think', 'tool', 'ask', 'takeover', 'pause', 'finish', 'end_job'] as const;

export function buildGraph(d: Desk, s: State, job: Job, checkpointer: BaseCheckpointSaver) {
  const channels = () => {
    const pause = job.pause;
    return channelsOf(s, { others: pause?.others ?? [], pc: pause?.pc, vaultMark: d.vaultMark() });
  };
  const go = (step: Step) => new Command({ goto: step === 'end' ? 'end_job' : step, update: channels() });
  // 채널 이름을 실행 때 만들므로 라이브러리의 타입은 `Command` 를 받지 못한다. 가는 곳은 `ends` 가 말한다.
  type Out = Record<string, unknown>;
  const node = (run: () => Promise<Command>) => async (): Promise<Out> => {
    try {
      return (await run()) as unknown as Out;
    } catch (e) {
      job.error = { e };
      throw e;
    }
  };
  const step = (run: (d: Desk, s: State) => Promise<Step>) => node(async () => go(await run(d, s)));

  const enter = node(async () => {
    await restoreRest(d, s);
    return go(route(d, s));
  });
  const pause = async (): Promise<Out> => {
    const waiting = job.pause;
    // 첫 문장이어야 한다. 이 앞의 것은 이을 때 다시 돈다.
    const answer = interrupt(waiting ? { kind: waiting.kind, callId: waiting.callId } : { kind: d.request?.kind, callId: d.request?.callId }) as Resume;
    return node(async () => {
      const continuation = job.continuation;
      job.pause = undefined;
      job.continuation = undefined;
      if ('refused' in answer) return go(await waiting!.refused(answer.refused, job.limit === true));
      if (continuation) return go(await continuation());
      await restoreRest(d, s);
      return go(route(d, s));
    })();
  };
  const done = node(async () => {
    await finish(d, s);
    job.exited = true;
    return new Command({ goto: END });
  });
  const endJob = node(async () => {
    job.exited = true;
    return new Command({ goto: END });
  });

  const State = Annotation.Root(Object.fromEntries(CHANNELS.map((c) => [c, Annotation<unknown>()])));
  const ends = [...NODES.filter((n) => n !== 'enter'), END];
  return new StateGraph(State)
    .addNode('enter', enter, { ends })
    .addNode('think', step(think), { ends })
    .addNode('tool', step(tools), { ends })
    .addNode('ask', step(ask), { ends })
    .addNode('takeover', step(takeover), { ends })
    .addNode('pause', pause, { ends })
    .addNode('finish', done, { ends: [END] })
    .addNode('end_job', endJob, { ends: [END] })
    .addEdge(START, 'enter')
    .compile({ checkpointer });
}
