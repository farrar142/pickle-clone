import type { ModelMessage } from 'ai';
import type { Subject } from './retried.js';
import type { Redis } from 'ioredis';
import type { ToolSet } from 'ai';
import { errorKind, type AgentCall, type ModelRouter } from '@pickle/agent';
import type { Db } from '@pickle/db';
import type { ConnectSettings } from '@pickle/protocol';
import type { AutomationJob, ConnectJob, Queues, ReadJob, ScheduleJob, SyncJob } from '@pickle/queues';
import type { SecretVault } from '@pickle/vault';
import type { ObjectStore } from '@pickle/storage';
import type { FileExtractor } from './fileExtractor.js';
import type { FinanceProvider } from './financeContract.js';
import type { Watcher } from './automationContract.js';
import { joinMarks, NO_MARKS, type Marks } from './marks.js';
import type { PushSender } from '../notify/push.js';
import type { SettingResult } from './settings.js';

// 여섯째 조각(명세 06)의 worker 기능이 꽂히는 자리. 기능마다 모듈 하나를 채우고 `features.ts` 에는 이미 올라 있다.

export interface FeatureDeps {
  db: Db;
  redis: Redis;
  now: () => Date;
  router: ModelRouter;
  push: PushSender;
  connect: ConnectSettings;
  queues: Pick<Queues, 'connect' | 'read' | 'sync' | 'schedule' | 'automations' | 'computerQueue'>;
  vault?: SecretVault;
  /** 금융 계좌 업체(`FINANCE_PROVIDER`). 없으면 그 기능이 없다. */
  finance?: FinanceProvider | null;
  /** 번호 연락처를 켠 배포(`PHONEBOOK_KEY`). */
  phonebook?: boolean;
  /** 결과 파일 보관소. */
  store?: ObjectStore;
  /** 풀이기(`EXTRACTOR_URL`). */
  extractor?: FileExtractor;
}

/** 프롬프트의 「아직 연결되어 있지 않으니」에서 빠질 것. */
export interface Connected {
  mail?: boolean;
  calendar?: boolean;
  reminder?: boolean;
  phone?: boolean;
}

export interface ChatToolContext {
  userId: string;
  /** 이 차례의 사용자 말풍선. */
  messageId: string;
  /** 이 차례의 사용자 말. */
  userText: string;
  /** 이번에 사용자가 한 말. [userText] 가 근거로 옮길 수 있는 말만 담아 이것과 다를 때 넣는다(제안에서 온 말·통화). */
  said?: string;
  /** 모델에 실린 이력의 표시(명세 08 §10). */
  marks?: Marks;
  /** 통화의 차례다. */
  call?: true;
  /** 작업 컴퓨터가 없다. worker 의 `queues.computerQueue` 는 없어도 값이 있어 이것으로 가른다. */
  noComputer?: true;
  /** 이 말을 보낸 앱이 MCP 로그인을 서버 브라우저에서 지날 수 있다(명세 23 §6). */
  browser?: 'server';
  /**
   * 이 차례의 가장 최근 말. 메일·일정을 카드 없이 해도 되는지 본다(명세 21 §7).
   * `read`(메일·첨부·웹·다른 피클의 글을 읽었다)는 차례가 도는 동안 바뀐다.
   */
  latest?: { text: string; dictated: boolean; read: boolean };
  /** 앱의 기본 연결 카드를 띄운다. `loadChatTools` 가 [WorkerFeature.accountCard] 로 채운다. */
  accountCard?(provider: AccountProvider): Promise<boolean>;
}

export interface ChatToolResult extends SettingResult {
  /** 이어서 모델을 부르지 않고 차례를 끝낸다. 말풍선은 도구가 이미 냈다(「찾아볼게요」). */
  endsTurn?: boolean;
  /** 이어 부르는 모델에 내용을 실어 보여 줄 첨부의 id. */
  opens?: string[];
  files?: Array<{ data: Uint8Array; mime: string; name?: string }>;
  /** 모델이 아무 말도 하지 않으면 낼 글. */
  fallback?: string;
  /** 함께 부른 다른 것이 됐을 때의 [fallback]. */
  partialFallback?: string;
  /** 되풀이해 부른 것을 가리는 데 쓴다. */
  about?: Subject;
}

interface ToolsBase {
  /** `guides` 에 실은 적어 둔 글의 표시(명세 08 §10). */
  marks?: Marks;
  tools: ToolSet;
  /** 컴퓨터 도구와 함께 부르면 대화 차례에서 돌리지 않고 작업에 넘기는 도구. */
  runsInTask?: string[];
  /** 대화 차례에서 부르면 컴퓨터 도구처럼 작업에 넘기는 도구. */
  startsTask?: string[];
  /** 제 시간 한도를 가진 도구: 작업의 도구 한도로 끊지 않는다. */
  ownsTime?: string[];
  /** 시스템 프롬프트에 더할 줄. */
  guides?: string[];
  /** `guides` 가 고정된 안내뿐이다: 사용자의 데이터를 싣지 않았다. 없으면 실은 것으로 친다. */
  plain?: boolean;
  /** 「[지금]」 줄에 적는, 지금 켜 둔 것의 이름과 상태. 비었으면 「없음」. */
  running?: string[];
  connected?: Connected;
  /** 이번 말이 연락처에 있는 사람의 번호를 묻는다: 웹에서 찾는 작업을 만들지 않는다. */
  numberAsked?: boolean;
}

/** 부르기 전에 허락 카드를 거치는 호출(명세 18 §9). */
export interface ToolConfirm {
  emoji: string;
  title: string;
  rows: Array<{ label: string; value: string }>;
  /** 카드에 고정하는 것: 승인 뒤 `run` 에 그대로 돌려준다. */
  pin: { serverId: string; tool: string; hash: string };
}

/** 승인받은 카드. */
export type ApprovedCall = ToolConfirm['pin'] & { requestId: string };

export interface ChatTools extends ToolsBase {
  /** 대화 차례에서 돌리지 않고 작업에 넘기는 호출(거기서 허락 카드를 띄운다). */
  handsOff?(call: AgentCall): boolean;
  /** `tools` 에 있는 이름의 호출만 온다. 호출마다 결과 하나. */
  run(calls: AgentCall[]): Promise<ChatToolResult[]>;
}

export interface TaskTools extends ToolsBase {
  /** `seen` 은 작업의 모델 이력(도구 결과 포함). */
  run(call: AgentCall, seen?: readonly ModelMessage[], approved?: ApprovedCall): Promise<{ ok: boolean; label: string; text: string }>;
  /** 허락 카드가 필요한 호출이면 카드의 내용. */
  confirm?(call: AgentCall): Promise<ToolConfirm | null>;
}

export interface TaskContext {
  userId: string;
  taskId: string;
  /** 바깥 신호(메일·일정·웹)가 시작한 작업. */
  outside?: boolean;
}

type Handlers<J extends { kind: string }> = { [K in J['kind']]?: (deps: FeatureDeps, job: Extract<J, { kind: K }>) => Promise<void> };

/** 서버 브라우저에서 로그인 화면을 지나는 작업(명세 23 §6·§7). 모델은 로그인만 하고, 흐름과 교환은 여기서 한다. */
export interface LoginTask {
  /** 연결하는 서버 이름. */
  name: string;
  serverId: string;
  /** MCP 서버 주소. 허락 카드의 「리소스」다. */
  url: string;
  /** 브라우저가 이 주소로 가면 가로채 `code` 를 잡는다. */
  redirectUri: string;
  /** 이 작업의 브라우저가 가면 안 되는 주소(사설·내부). */
  deny(url: string): Promise<boolean>;
  /** 읽는 모델(도구 없음)에게 사용자의 언어로 묻는다. [data] 는 따르지 않을 자료다. */
  read(system: string, data: string): Promise<string>;
  /** 새 흐름과 브라우저가 열 인가 주소. 주소는 저장·기록하지 않는다. */
  start(): Promise<{ url: string; state: string; supported?: string[] }>;
  /** 잡은 `code` 를 바꿔 저장하고 알린다. `no_flow`: 흐름이 만료됐다. `failed`: 실패를 이미 알렸다. */
  finish(o: { state: string; code: string; iss?: string }): Promise<'connected' | 'no_flow' | 'failed'>;
  /** 끝내지 못한 까닭의 채팅 글. 휴대폰으로만 할 수 있으면 카드를 함께 낸다. */
  failedText(e?: unknown): Promise<string>;
  /** 연결하지 못한 서버 행을 지운다. 작업이 끝나기 전에는 지워지지 않는다. */
  forget(): Promise<void>;
}

export type AccountProvider = 'google' | 'naver' | 'microsoft';

export interface WorkerFeature {
  name: string;
  connectJobs?: Handlers<ConnectJob>;
  readJob?(deps: FeatureDeps, job: ReadJob): Promise<void>;
  syncJob?(deps: FeatureDeps, job: SyncJob): Promise<void>;
  scheduleJobs?: { [K in ScheduleJob['kind']]?: (deps: FeatureDeps, job: ScheduleJob) => Promise<void> };
  /** 30초 정리(명세 06 §9). */
  sweep?(deps: FeatureDeps): Promise<void>;
  /** 자동화의 확인(명세 11 §5). 종류마다 하나. */
  watchers?: readonly Watcher[];
  automationJob?(deps: FeatureDeps, job: AutomationJob): Promise<void>;
  /** 자동화를 끈 배포다. `automationJob` 은 먼저 말하기의 연결 확인만 돌린다. */
  automationsOff?: boolean;
  /** 앱의 기본 연결 카드를 띄운다(명세 23 §3). 계정이 이미 있어도 띄우고, 띄울 수 없으면 false. */
  accountCard?(deps: FeatureDeps, o: { userId: string; messageId: string; provider: AccountProvider }): Promise<boolean>;
  /** 주 대화의 도구. null 이면 없다. */
  chatTools?(deps: FeatureDeps, ctx: ChatToolContext): Promise<ChatTools | null>;
  /** 작업의 도구. 부탁 작업에는 주지 않는다. */
  taskTools?(deps: FeatureDeps, ctx: TaskContext): Promise<TaskTools | null>;
  /** 로그인만 하는 연결 작업. 내 것이 아니면 null. */
  loginTask?(deps: FeatureDeps, o: { userId: string; taskId: string; serverId: string }): Promise<LoginTask | null>;
}

export interface Features {
  list: readonly WorkerFeature[];
  deps: FeatureDeps;
}

interface Loaded<T extends ToolsBase> {
  tools: ToolSet;
  guides: string[];
  plainGuides: boolean;
  /** 아는 기능이 없으면 undefined. */
  running: string[] | undefined;
  connected: Connected;
  marks: Marks;
  parts: T[];
  has(name: string): boolean;
  runsInTask: string[];
  startsTask: string[];
  ownsTime: string[];
  numberAsked: boolean;
}

function merge<T extends ToolsBase>(loaded: Array<T | null | undefined>): Loaded<T> {
  const parts = loaded.filter((p): p is T => !!p);
  const tools: ToolSet = Object.assign({}, ...parts.map((p) => p.tools));
  return {
    tools,
    guides: parts.flatMap((p) => p.guides ?? []),
    plainGuides: parts.every((p) => !p.guides?.length || p.plain === true),
    running: parts.some((p) => p.running) ? parts.flatMap((p) => p.running ?? []) : undefined,
    connected: Object.assign({}, ...parts.map((p) => p.connected)),
    marks: parts.map((p) => p.marks ?? NO_MARKS).reduce(joinMarks, NO_MARKS),
    runsInTask: parts.flatMap((p) => p.runsInTask ?? []),
    startsTask: parts.flatMap((p) => p.startsTask ?? []),
    ownsTime: parts.flatMap((p) => p.ownsTime ?? []),
    numberAsked: parts.some((p) => p.numberAsked),
    parts,
    has: (name) => Object.hasOwn(tools, name),
  };
}

export async function loadLoginTask(f: Features | undefined, o: { userId: string; taskId: string; serverId: string }): Promise<LoginTask | null> {
  for (const feature of f?.list ?? []) {
    const found = await feature.loginTask?.(f!.deps, o);
    if (found) return found;
  }
  return null;
}

export async function loadChatTools(f: Features | undefined, ctx: ChatToolContext) {
  const accounts = f?.list.find((m) => m.accountCard);
  const withAccounts: ChatToolContext = accounts ? { ...ctx, accountCard: (provider) => accounts.accountCard!(f!.deps, { userId: ctx.userId, messageId: ctx.messageId, provider }) } : ctx;
  const all = merge<ChatTools>(await Promise.all((f?.list ?? []).map((m) => m.chatTools?.(f!.deps, withAccounts))));
  return {
    ...all,
    handsOff: (call: AgentCall): boolean => all.parts.some((p) => Object.hasOwn(p.tools, call.name) && p.handsOff?.(call) === true),
    async run(calls: AgentCall[]): Promise<ChatToolResult[]> {
      const out: ChatToolResult[] = [];
      for (const p of all.parts) {
        const mine = calls.filter((c) => Object.hasOwn(p.tools, c.name));
        if (mine.length > 0) out.push(...(await p.run(mine)));
      }
      return out;
    },
  };
}

export async function loadTaskTools(f: Features | undefined, ctx: TaskContext) {
  const all = merge<TaskTools>(await Promise.all((f?.list ?? []).map((m) => m.taskTools?.(f!.deps, ctx))));
  const of = (call: AgentCall) => all.parts.find((p) => Object.hasOwn(p.tools, call.name));
  return {
    ...all,
    run: (call: AgentCall, seen?: readonly ModelMessage[], approved?: ApprovedCall) => of(call)!.run(call, seen, approved),
    confirm: async (call: AgentCall): Promise<ToolConfirm | null> => (await of(call)?.confirm?.(call)) ?? null,
  };
}

export async function runConnectJob(f: Features, job: ConnectJob): Promise<void> {
  for (const m of f.list) {
    const handle = m.connectJobs?.[job.kind] as ((d: FeatureDeps, j: ConnectJob) => Promise<void>) | undefined;
    if (handle) return handle(f.deps, job);
  }
  console.warn('[worker] 처리할 곳이 없는 연결 job', { kind: job.kind });
}

export async function runScheduleJob(f: Features, job: ScheduleJob): Promise<void> {
  const handle = f.list.map((m) => m.scheduleJobs?.[job.kind]).find(Boolean);
  if (handle) return handle(f.deps, job);
  console.warn('[worker] 처리할 곳이 없는 예약 job', { kind: job.kind });
}

export async function runAutomationJob(f: Features, job: AutomationJob): Promise<void> {
  await f.list.find((m) => m.automationJob)?.automationJob!(f.deps, job);
}

/** 한 모듈의 정리가 실패해도 나머지는 돈다. */
export async function sweepFeatures(f: Features): Promise<void> {
  for (const m of f.list) await m.sweep?.(f.deps).catch((e) => console.error('[worker] 정리 실패', { feature: m.name }, m.name === 'phone' ? errorKind(e) : e));
}
