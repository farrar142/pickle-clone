/** 그래프를 돌리는 job. 대기는 노드 밖에서 열고 기다린 뒤 `Command({ resume })` 로 `pause` 노드를 잇는다. */
import { Command, isInterrupted } from '@langchain/langgraph';
import { logFailure } from '@pickle/agent';
import { withConnection } from '@pickle/db';
import { EngineMismatchError } from '../loop/base.js';
import type { Desk } from '../loop/desk.js';
import { CHANNELS, channelsOf, FIRST_CHANNELS, fromChannels, type State } from '../loop/state.js';
import type { ResumeState } from '@pickle/core/task/permission.js';
import { buildGraph, type Job } from './graph.js';
import { storedSaver, TaskSaver } from './saver.js';

/** 라이브러리가 작업 내용을 밖으로 보내지 않게 한다: 추적은 이 변수들로만 켜진다. */
export function silenceTracing(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of Object.keys(env)) if (name.startsWith('LANGSMITH_') || name.startsWith('LANGCHAIN_')) delete env[name];
}

/** 라이브러리 오류의 글에는 상태 값이 섞일 수 있어 이름과 코드만 남긴다. */
export class GraphError extends Error {
  constructor(e: unknown) {
    const { name, code } = (e ?? {}) as { name?: string; code?: string };
    super(`graph engine error: ${name ?? 'unknown'}${code ? ` ${code}` : ''}`);
  }
}

function mismatch(taskId: string, reason: string): EngineMismatchError {
  const error = new EngineMismatchError(reason);
  logFailure('task_engine_mismatch', { taskId, reason }, error);
  return error;
}

export function graphRun(d: Desk, s: State) {
  silenceTracing();
  const job: Job = {};
  const saver = new TaskSaver(storedSaver(d.db));
  const graph = buildGraph(d, s, job, saver);
  const config = { configurable: { thread_id: d.taskId }, durability: 'exit' as const, recursionLimit: 10_000 };

  /** 체크포인트가 없어 `tasks.resume` 에서 잇는다: 그래프는 처음(`enter`)부터 돌고 거기서 되살린다. */
  let fromTask = false;

  /** 이어 갈 것을 체크포인트, `tasks.resume` 순으로 읽는다(명세 §11). 이 코드가 이을 수 없는 것이면 던진다. */
  const load = async (): Promise<ResumeState> => {
    let values: Record<string, unknown>;
    let next: string[];
    let callId: unknown;
    try {
      const tuple = await saver.getTuple(config);
      if (!tuple) {
        if (!d.resume) throw mismatch(d.taskId, 'no_checkpoint');
        fromTask = true;
        return d.resume;
      }
      values = tuple.checkpoint.channel_values;
      if (Object.keys(values).some((c) => !(c in graph.channels))) throw mismatch(d.taskId, 'unknown_channel');
      // 저장한 때의 채널을 기준으로 본다: 그 뒤에 더한 채널은 처음 값으로 잇는다.
      const then = tuple.checkpoint.channel_versions;
      if (CHANNELS.some((c) => (FIRST_CHANNELS.includes(c) || c in then) && values[c] === undefined)) throw mismatch(d.taskId, 'missing_value');
      const state = await graph.getState(config);
      next = state.next;
      callId = (state.tasks[0]?.interrupts[0]?.value as { callId?: unknown } | undefined)?.callId;
    } catch (e) {
      throw e instanceof EngineMismatchError ? e : new GraphError(e);
    }
    if (next.join() !== 'pause') throw mismatch(d.taskId, 'not_paused');
    if (callId !== d.request?.callId) throw mismatch(d.taskId, 'call_mismatch');
    return fromChannels(values, { peer: d.peer, onPc: d.pcMode });
  };

  const run = async (): Promise<void> => {
    d.suspend = async (pause) => {
      job.pause = pause;
      return 'pause';
    };
    let input: Parameters<typeof graph.invoke>[0] = d.resumeRequestId && !fromTask ? new Command({ resume: { requestId: d.resumeRequestId } }) : channelsOf(s, { others: [] });
    for (;;) {
      let out: unknown;
      try {
        out = await graph.invoke(input, config);
      } catch (e) {
        throw job.error?.e === e ? e : new GraphError(e);
      }
      if (!isInterrupted(out)) {
        if (!job.exited) throw mismatch(d.taskId, 'ended_without_exit');
        return;
      }
      const pause = job.pause;
      if (!pause) throw mismatch(d.taskId, 'interrupted_without_pause');
      const opened = await withConnection(d.db, (db, client) => pause.open({ db, keep: () => saver.write(client, d.taskId) }));
      if ('refused' in opened) {
        job.limit = opened.limit === true;
        input = new Command({ resume: { refused: opened.refused } });
        continue;
      }
      saver.commit();
      const continuation = await opened.hold();
      if (!continuation) return;
      job.continuation = continuation;
      input = new Command({ resume: { requestId: opened.requestId } });
    }
  };

  return { graph, saver, load, run };
}
