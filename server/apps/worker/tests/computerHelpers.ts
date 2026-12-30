import { MockLanguageModelV4 } from 'ai/test';
import { LauncherError, type ToolOutcome } from '@pickle/computer';
import type { ModelRouter } from '@pickle/agent';
import { eq } from 'drizzle-orm';
import { tasks, type Db } from '@pickle/db';
import { storedSaver } from '../src/run/graph/saver.js';
import { fromChannels } from '../src/run/loop/state.js';
import type { ResumeState } from '@pickle/core/task/permission.js';
import { createTaskCard, type TaskCardState } from '@pickle/events';
import type { Handoff } from '../src/run/task.js';
import { withoutNow, type Env } from './helpers.js';
import type { ComputerProvider, ComputerSession } from '../src/computer/computer.js';

const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } };
const result = (content: unknown[], tool: boolean) => ({ content, finishReason: { unified: tool ? 'tool-calls' : 'stop', raw: 'x' }, usage, warnings: [] }) as never;

export const textReply = (text: string) => result([{ type: 'text', text }], false);
/** 출력 상한에 걸려 끊긴 도구 호출(입력의 긴 content 가 빠진 꼴). */
export const truncatedToolReply = (calls: Array<{ id: string; name: string; input: unknown }>) =>
  ({ content: calls.map((c) => ({ type: 'tool-call', toolCallId: c.id, toolName: c.name, input: JSON.stringify(c.input) })), finishReason: { unified: 'length', raw: 'max_tokens' }, usage, warnings: [] }) as never;
export const toolReply = (calls: Array<{ id: string; name: string; input: unknown }>, lead?: string) =>
  result([...(lead ? [{ type: 'text', text: lead }] : []), ...calls.map((c) => ({ type: 'tool-call', toolCallId: c.id, toolName: c.name, input: JSON.stringify(c.input) }))], true);

export interface Prompt {
  system: string;
  roles: string[];
  json: string;
  tools: string[];
  /** 「[지금]」 줄을 떼기 전의 마지막 메시지. */
  rawLast: string;
}

/** 프롬프트를 보고 답을 고르는 목 모델. 부른 프롬프트는 `seen` 에 쌓인다. */
export function scriptedRouter(handler: (p: Prompt, n: number) => unknown, title: string | ((prompt: string) => string) = '데이트 코스 조사') {
  const seen: Prompt[] = [];
  const main = new MockLanguageModelV4({
    doGenerate: async (o) => {
      const prompt = withoutNow(o.prompt as Array<{ role: string; content: unknown }>);
      const p: Prompt = { system: String(prompt[0]!.content), roles: prompt.slice(1).map((m) => m.role), json: JSON.stringify(prompt), tools: (o.tools ?? []).map((t) => t.name), rawLast: JSON.stringify(o.prompt.at(-1)) };
      seen.push(p);
      const r = handler(p, seen.length);
      if (r instanceof Error) throw r;
      return r as never;
    },
  });
  const light = new MockLanguageModelV4({ doGenerate: async (o) => textReply(typeof title === 'string' ? title : title(JSON.stringify(o.prompt))) });
  const router: ModelRouter = { model: (role) => (role === 'main' ? main : light) };
  return { router, seen };
}

export interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(v: T): void;
}
export const deferred = <T = void>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

/** 가짜 컴퓨터: 열림·닫힘·도구 실행을 기록하고, 도구 실행을 `gate` 로 붙잡아 둘 수 있다. */
export class FakeComputer implements ComputerProvider {
  opened: string[] = [];
  closed: string[] = [];
  runs: Array<{ taskId: string; tool: string; input: unknown }> = [];
  running = 0;
  maxRunning = 0;
  /** 있으면 도구 실행이 이 약속이 풀릴 때까지 기다린다(작업 id 별). */
  gates = new Map<string, Deferred>();
  /** 도구 실행 하나를 영원히 붙잡는다(멈춤 시험). */
  hang = false;
  /** 앞으로 이만큼의 실행만 영원히 붙잡는다. */
  hangNext = 0;
  /** 다음 실행에서 한 번 던진다. */
  failNext: Error | null = null;
  openError: Error | null = null;
  /** 이 작업들은 여는 데 `openError` 대신 launcher 의 `busy` 로 거절당한다. */
  full = new Set<string>();
  cleaned: string[] = [];
  /** 열림·닫힘이 일어날 때마다 불린다(시험이 사건으로 기다리게). */
  onChange: () => void = () => {};
  outcome: (tool: string, input: unknown) => ToolOutcome = (tool, input) => ({ ok: true, label: `${tool} 했어요`, text: `결과 ${JSON.stringify(input)}` });

  async cleanup(o: { taskId: string }): Promise<void> {
    this.cleaned.push(o.taskId);
  }

  async open(o: { taskId: string }): Promise<ComputerSession> {
    if (this.openError) throw this.openError;
    if (this.full.has(o.taskId)) {
      this.onChange();
      throw new LauncherError('busy', '컴퓨터 칸이 다 찼다');
    }
    this.opened.push(o.taskId);
    this.running += 1;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    this.onChange();
    return {
      run: async (tool, input) => {
        this.runs.push({ taskId: o.taskId, tool, input });
        if (this.failNext) {
          const error = this.failNext;
          this.failNext = null;
          throw error;
        }
        if (this.hang || this.hangNext-- > 0) await new Promise(() => {});
        await this.gates.get(o.taskId)?.promise;
        return this.outcome(tool, input);
      },
      close: async () => {
        this.closed.push(o.taskId);
        this.running -= 1;
        this.onChange();
      },
    };
  }
}

export const SEARCH = { id: 'c1', name: 'browser_open', input: { url: 'https://search.naver.com/search.naver?query=%EC%84%9C%EC%9A%B8' } };

/** 작업과 카드를 직접 만든다(작업 실행만 따로 볼 때). */
export async function seedTask(e: Env, userId: string, calls: Array<{ id: string; name: string; input: unknown }> = [SEARCH], title = '맛집 조사'): Promise<{ taskId: string; cardId: string }> {
  const handoff: Handoff = {
    messages: [{ role: 'user', content: '서울 맛집 찾아줘' }, { role: 'assistant', content: calls.map((c) => ({ type: 'tool-call' as const, toolCallId: c.id, toolName: c.name, input: c.input })) }],
    calls,
  };
  const [t] = await e.t.db.insert(tasks).values({ userId, title, status: 'queued', handoff }).returning({ id: tasks.id });
  const state: TaskCardState = { title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  const c = await createTaskCard(e.t.db, e.redis, { userId, taskId: t!.id, state });
  return { taskId: t!.id, cardId: c.cardId };
}

/** 멈춘 작업에 남은 것: loop 는 `tasks.resume`, graph 는 체크포인트를 같은 꼴로 읽는다. */
export async function savedState(db: Db, taskId: string): Promise<ResumeState> {
  const [t] = await db.select({ resume: tasks.resume }).from(tasks).where(eq(tasks.id, taskId));
  if (t!.resume) return t!.resume as ResumeState;
  const tuple = await storedSaver(db).getTuple({ configurable: { thread_id: taskId } });
  return fromChannels(tuple!.checkpoint.channel_values, { peer: false, onPc: false });
}
