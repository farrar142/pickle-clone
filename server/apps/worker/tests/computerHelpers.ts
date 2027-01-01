import { MockLanguageModelV4 } from 'ai/test';
import { LauncherError, type Press, type ToolOutcome } from '@pickle/computer';
import { elementLine, hasMoneyWord, nameOf } from '@pickle/core/purchase/payName.js';
import { PICKS } from '@pickle/core/purchase/purchase.js';
import { PAY_JUDGE_SYSTEM, type ModelRouter, type PayJudgeInput, type PayVerdict } from '@pickle/agent';
import { eq, sql } from 'drizzle-orm';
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
/** 결제 판정의 가짜 답: 돈이 나가는 말(이나 「확인」)이면 끝내는 누름이고, 이미 누른 것과 같은 이름이면 다시 내는 것이다. */
export const fakePayVerdict = (i: PayJudgeInput): PayVerdict => ({
  press: !i.button || i.button === '확인' || hasMoneyWord(i.button) ? 'commit' : 'step',
  relation: i.pressed.some((p) => p.button === i.button) || !i.button ? 'again' : 'next',
  rule: 0,
});

/** 가벼운 모델의 호출이 결제 판정이면 `pay` 로 답하고, 아니면 null. 물은 것은 `judged` 에 남긴다. */
export function payReply(o: { prompt: unknown }, pay: (i: PayJudgeInput) => PayVerdict = fakePayVerdict, judged: PayJudgeInput[] = []) {
  const [system, user] = o.prompt as Array<{ content: unknown }>;
  if (system!.content !== PAY_JUDGE_SYSTEM) return null;
  judged.push(JSON.parse((user!.content as Array<{ text: string }>)[0]!.text) as PayJudgeInput);
  return textReply(JSON.stringify(pay(judged.at(-1)!)));
}

export function scriptedRouter(handler: (p: Prompt, n: number) => unknown, title: string | ((prompt: string) => string) = '데이트 코스 조사', pay: (i: PayJudgeInput) => PayVerdict = fakePayVerdict) {
  /** 결제 판정에 넣은 것. */
  const judged: PayJudgeInput[] = [];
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
  const light = new MockLanguageModelV4({ doGenerate: async (o) => payReply(o, pay, judged) ?? textReply(typeof title === 'string' ? title : title(JSON.stringify(o.prompt))) });
  const router: ModelRouter = { model: (role) => (role === 'main' ? main : light) };
  return { router, seen, judged };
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
  /** 누르는 순간에 읽는 요소와 화면. 기본은 `outcome` 의 글에서 [ref] 줄을 찾는다. */
  press: (tool: string, input: unknown) => Press = (tool, input) => {
    const own = this.outcome(tool, input);
    const ref = (input as { ref?: string }).ref ?? '';
    const text = own.text.includes('[ref=') ? own.text : this.outcome('browser_read', {}).text;
    const line = tool === 'browser_click' ? elementLine([text], ref) : null;
    // 요소 줄을 그리지 않는 시험의 누름은 결제와 무관한 버튼이다.
    const names = line && nameOf(line) ? [nameOf(line)] : text.includes('[ref=') ? [] : ['다음'];
    return { names, pick: !!line && PICKS.test(line), role: 'button', around: '', title: '', url: own.pageUrl ?? '', cardField: false, headings: [], text };
  };
  /** 다음 누름은 요소를 못 찾는다(누르지 않은 것이 분명한 실패). */
  missNext = false;
  /** 파일을 받을 칸의 사이트. */
  uploadHost = 'gov.example';
  uploaded: Array<{ name: string; text: string }> = [];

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
      uploadTarget: async () => ({ host: this.uploadHost, to: null }),
      run: async (tool, input, ctx) => {
        if (ctx.file) this.uploaded.push({ name: ctx.file.name, text: new TextDecoder().decode(ctx.file.data) });
        // ref 가 없는 누름은 진짜 브라우저에서 누를 것을 찾기 전에 끝난다.
        const sends = (tool === 'browser_click' && !!(input as { ref?: string }).ref) || (tool === 'browser_type' && !!(input as { submit?: boolean }).submit);
        if (sends && this.missNext) {
          this.missNext = false;
          return { ok: false, label: '누르지 못했어요', text: 'ref 를 찾지 못했다' };
        }
        const held = sends && ctx.gate ? await ctx.gate(this.press(tool, input)) : null;
        if (typeof held === 'string') return { ok: false, label: '누르지 못했어요', text: held };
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

/** [taskId] 의 작업 카드를 끝 상태로 쓰는 것만 DB 가 거절하게 한다(전이 뒤 카드 앞에서 멈춘 것). 돌려주는 함수가 되돌린다. */
export async function breakCardClose(e: Env, taskId: string): Promise<() => Promise<void>> {
  const name = `break_card_${taskId.replaceAll('-', '')}`;
  await e.t.db.execute(sql.raw(`create function ${name}() returns trigger language plpgsql as $$ begin raise exception 'card write broken'; end $$`));
  await e.t.db.execute(sql.raw(`create trigger ${name} before update on cards for each row when (new.task_id = '${taskId}' and new.state->>'status' in ('succeeded', 'failed')) execute function ${name}()`));
  return async () => void (await e.t.db.execute(sql.raw(`drop function ${name}() cascade`)));
}

/** 멈춘 작업에 남은 것: loop 는 `tasks.resume`, graph 는 체크포인트를 같은 꼴로 읽는다. */
export async function savedState(db: Db, taskId: string): Promise<ResumeState> {
  const [t] = await db.select({ resume: tasks.resume }).from(tasks).where(eq(tasks.id, taskId));
  if (t!.resume) return t!.resume as ResumeState;
  const tuple = await storedSaver(db).getTuple({ configurable: { thread_id: taskId } });
  return fromChannels(tuple!.checkpoint.channel_values, { peer: false, onPc: false });
}
