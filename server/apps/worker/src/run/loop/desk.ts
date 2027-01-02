/** 저장하지 않는 것: 이 job 이 읽어 온 행, 컴퓨터 세션, 로그인 상태, 이번 job 동안만 뜻이 있는 표시. job 하나에 하나. */
import { and, eq, isNull } from 'drizzle-orm';
import { LauncherError, PageStalledError, stepLabel, type PressGate, type ToolOutcome, type VaultMark, type UploadFile } from '@pickle/computer';
import { cards, permissionRequests, tasks, taskSteps } from '@pickle/db';
import { COMPUTER_CLOSED_TEXT, DEFAULT_PROVIDER, logFailure, pickRouter, runAgentStep, type AgentCall, type PcTabsSupport } from '@pickle/agent';
import { closeTask, patchCard, usagePromptLine, waitNonePending, PEER_TASK_DONE_TEXT, PEER_TASK_NOT_DONE_TEXT } from '@pickle/events';
import type { TransitionExtra } from '@pickle/core/task/taskState.js';
import { ComputerStuckError, type ComputerSession } from '../../computer/computer.js';
import { keepLoginState, type ComputerLoginState } from '../../computer/loginState.js';
import { resumeAfterLogin } from '@pickle/core/automation/login.js';
import { pendingInterrupt } from '@pickle/core/task/interrupt.js';
import { recentScreens } from '../../base/history.js';
import { noopPush } from '@pickle/core/notify/push.js';
import { hasClosedCard, retitleOps } from '../../base/retitle.js';
import { loadTaskTools } from '@pickle/core/base/feature.js';
import { attachmentSession, openedAttachment, seesOf } from '@pickle/core/chat/attachmentContent.js';
import { followRun, computerRunsOfDay, automationHeading, runHeading, runOrigin, COMPUTER_LIMIT_TEXT, COMPUTER_RUNS_PER_DAY } from '@pickle/core/schedule/taskRun.js';
import type { ResumeState } from '@pickle/core/task/permission.js';
import type { BusyWait, Handoff, TaskDeps } from '../task.js';
import type { NoSlot } from '../task.js';
import { ComputerOpenError, DEFAULT_LOGIN_STATE_SAVE_MS, DEFAULT_MAX_MODEL_CALLS, DEFAULT_MAX_STEPS, DEFAULT_STALL_MS, DEFAULT_START_STALL_MS, JUDGE_WAIT_MS, SeatFullError, StalledError, StartStalledError, withStall } from './base.js';
import type { LoginRun } from './login.js';
import { openLogin } from './loginOpen.js';
import type { Pause } from './pause.js';
import type { Step } from './route.js';
import type { State } from './state.js';
import { watchSession } from '../../task/liveView.js';

export type Desk = NonNullable<Awaited<ReturnType<typeof openDesk>>>;

/** 이을 작업이 없으면(이미 돌았거나 닫힘) null. */
export async function openDesk(deps: TaskDeps, taskId: string, resumeRequestId: string | null, s: State, busy?: BusyWait) {
  const { db, redis } = deps;
  const now = deps.now ?? (() => new Date());

  const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
  if (!task || task.status !== (resumeRequestId ? 'awaiting_permission' : 'queued')) return null;
  const [card] = await db.select().from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).limit(1);
  if (!card) throw new Error(`작업 카드가 없다: ${taskId}`);
  const userId = task.userId;
  const handoff = task.handoff as Handoff | null;
  const peer = task.peerErrandId !== null || handoff?.peer === true;
  /** MCP 연결 작업: 로그인만 한다(명세 23 §6). */
  const connect = task.mcpServerId !== null;
  const { router, provider } = pickRouter(deps.router, userId, handoff?.provider ?? (peer || connect ? undefined : DEFAULT_PROVIDER));
  // 부탁 작업과 연결 작업은 첫 실행 때 정한 공급자를 끝까지 쓴다.
  if ((peer || connect) && handoff && !handoff.provider) await db.update(tasks).set({ handoff: { ...handoff, provider } }).where(eq(tasks.id, taskId));
  /** 화면 도구를 주는가와 모델이 그림을 보는가. 작업의 공급자로 정해 끝까지 같다(명세 10 §10). */
  // 사람이 앱에서 시작한 일에만 준다: 예약 실행·통화에서 시작한 일은 뺀다(명세 10 §16).
  const fromSomeoneElse = task.scheduleRunId !== null || task.fromCallId !== null || task.fromSuggestion;
  const screen = deps.pc && !fromSomeoneElse && !connect ? { images: router.seesImages?.(provider) ?? deps.router.seesImages?.(provider) ?? true } : undefined;
  const stallMs = deps.stallMs ?? DEFAULT_STALL_MS;
  const startStallMs = Math.min(deps.startStallMs ?? DEFAULT_START_STALL_MS, stallMs);
  const modelStallMs = deps.stallMs ?? router.patience?.stallMs ?? DEFAULT_STALL_MS;
  const judgeWaitMs = router.patience?.turnMs ?? JUDGE_WAIT_MS;
  const resume = task.resume as ResumeState | null;
  const [request] = resumeRequestId ? await db.select().from(permissionRequests).where(eq(permissionRequests.id, resumeRequestId)).limit(1) : [];
  const runId = task.scheduleRunId;
  const origin = runId ? await runOrigin(db, runId) : null;
  const pcMode = task.pcTask;
  const push = deps.push ?? noopPush;

  /** 모델에 싣는 시각. 마지막 말 뒤에 두므로 호출마다 바꾸면 그 뒤의 프롬프트 캐시가 깨진다. */
  let shownNow: Date | undefined;
  const d = {
    deps, db, redis, now, task, card, taskId, userId, handoff, peer, outside: !!origin?.outside, router, provider, screen, stallMs, judgeWaitMs, push, runId, pcMode, request, resume, resumeRequestId, busy,
    maxSteps: deps.maxSteps ?? DEFAULT_MAX_STEPS,
    maxModelCalls: deps.maxModelCalls ?? DEFAULT_MAX_MODEL_CALLS,
    heading: runId ? `${(origin ? automationHeading : runHeading)(task.title ?? '작업')}\n` : '',
    fromAutomation: origin ? { automationId: origin.automationId } : {},
    // 바깥 신호(메일·일정·웹)가 시작시킨 일은 내 PC 로 옮기지 않는다(명세 11).
    pcAllowed: !peer && !connect && !origin?.outside && !!deps.pc,
    // 부탁 작업에는 비밀 보관이 없다: 로그인·카드 입력은 주인이 직접 조작으로 한다. PC 작업에도 없다.
    vault: peer || pcMode ? undefined : deps.vault,
    /** 인증번호 카드에 답이 없었다: 이어 가는 길에서 비밀번호를 거듭 넣지 않는다. */
    unattended: request?.kind === 'vault' && (request.vault as { closedBy?: string }).closedBy === 'timeout',
    /** 완료 화면에서 읽은 번호. 허락 대기 뒤에 이어 가도 남게 카드에 둔다. */
    receipts: [...((card.state as { receipts?: string[] }).receipts ?? [])],

    session: null as ComputerSession | null,
    /** 연결 작업의 로그인 흐름. 컴퓨터를 열기 전에 채운다. */
    login: null as LoginRun | null,
    loginState: null as ComputerLoginState | null,
    /** 직접 조작 뒤 컨테이너를 내렸다: 새 컨테이너를 열지 않고 지금까지의 결과로 마무리한다. */
    computerGone: false,
    /** 사용자가 시작한 직접 조작: 이번 모델 차례에 열어 봤다 · 마지막에 열지 못했다. */
    askTried: false,
    askRefused: false,
    /** 첫 단계 앞에서 멈춰 컨테이너를 새로 띄운 적이 있다. 작업마다 한 번만. */
    restarted: false,
    /** `running` 이 되기 전에는 도구를 하나도 실행하지 않아 처음으로 되돌려도 된다. */
    running: false,
    /** 모델의 마지막 답 말풍선이 이미 나갔다(실패 고정 문구를 겹쳐 붙이지 않는다 — 리뷰 S13). */
    answered: false,
    /** 누르기·입력을 시작했는데 결과를 적지 못했다. */
    attempting: false,
    /** 칸이 없어 작업을 줄로 되돌렸다: `full` 은 이 worker, `busy` 는 launcher. */
    parked: null as NoSlot | null,
    system: '',
    /** 프롬프트의 사용량 줄. job 에 한 번만 읽는다(호출마다 바꾸면 프롬프트 캐시가 깨진다). */
    usage: peer ? undefined : await usagePromptLine(db, userId, now()),
    /** 이 PC 가 내 탭을 다룰 수 있는가. 작업 중에 PC 를 고를 수 있어 프롬프트를 만들 때마다 다시 본다. */
    pcTabs: 'none' as PcTabsSupport,
    feature: null as unknown as Awaited<ReturnType<typeof loadTaskTools>>,
    /** 지난 첨부를 보는 도구(명세 15 §3.4). 부탁 작업과 바깥 신호가 띄운 작업에는 없다. */
    attachments: !peer && !connect && !origin?.outside && deps.store ? await attachmentSession({ db, store: deps.store, ...(deps.extractor ? { extractor: deps.extractor } : {}) }, userId, seesOf(router, deps.router, provider)) : null,
    /** 사람을 기다리려 멈춘다. 그래프를 돌리는 job 이 바꿔 끼운다. */
    suspend: (() => Promise.reject(new Error('대기를 받을 그래프가 없다'))) as (p: Pause) => Promise<Step>,

    patch: (ops: Parameters<typeof patchCard>[2]['ops']) => patchCard(db, redis, { userId, cardId: card.id, ops }),
    /** 끝 상태와 카드를 함께 쓴다. 이미 끝난 작업이면 false. */
    close: (to: 'succeeded' | 'failed', extra: TransitionExtra, ops: Parameters<typeof patchCard>[2]['ops']) => closeTask(db, redis, to, { userId, taskId, ...extra, ops }),
    // 부탁 작업의 알림은 고정 문구다: 답·화면의 글을 싣지 않는다.
    notify: (ok: boolean, summary: string, notDone = false) => push.sendTaskDone({ userId, taskId, cardId: card.id, title: task.title ?? '작업', ok: peer ? ok && !notDone : ok, summary: peer ? (ok && !notDone ? PEER_TASK_DONE_TEXT : PEER_TASK_NOT_DONE_TEXT) : summary }).catch(() => {}),
    follow: async (): Promise<void> => {
      if (runId && deps.features) await followRun(deps.features.deps, taskId).catch((e) => logFailure('schedule_run_not_followed', { taskId }, e));
    },
    /** 밖으로 나가는 글에서 푼 값을 가린다(명세 §6). */
    redact: async (text: string): Promise<string> => (d.session?.vault ? d.session.vault.redact(text) : text),
    // 부탁 작업의 제목은 「{별명}님 부탁」 그대로다.
    retitle: async (done?: string) => (peer || connect || runId ? [] : retitleOps({ db, router, redact: d.redact }, task, done)),
    /** 끝나기 전의 작업 줄 제목 연산. */
    whileOpen: async (ops: Awaited<ReturnType<typeof retitleOps>>) => (ops.length > 0 && (await hasClosedCard(db, taskId)) ? [] : ops),
    /** 끝날 때: 그동안 미룬 제목까지 맞춘다. */
    finalTitle: async (ops: Awaited<ReturnType<typeof retitleOps>>) => (task.title && (await hasClosedCard(db, taskId)) ? [{ op: 'replace' as const, path: '/title', value: task.title }] : ops),
    /** 새 말을 판정하는 중이면 끝나기를 기다린 뒤 읽는다: 되돌릴 수 없는 일 앞에서만 쓴다. */
    heard: async () => {
      await waitNonePending(redis, 'judging', userId, judgeWaitMs);
      return pendingInterrupt(db, taskId);
    },
    /** 모델 한 번. 줄을 서는 느린 공급자면 끊긴 작업으로 보이지 않게 소식을 남긴다. */
    askModel: async (input: Omit<Parameters<typeof runAgentStep>[0], 'router' | 'abortSignal' | 'now'>) => {
      const beat = router.patience && setInterval(() => void db.update(tasks).set({ heartbeatAt: now() }).where(eq(tasks.id, taskId)).catch(() => {}), 60_000);
      try {
        // 첨부를 연 결과가 실린 호출은 다른 공급자로 넘기지 않는다.
        const used = openedAttachment(input.messages) ? (deps.router.use?.(provider, userId, { noOverflow: true }) ?? router) : router;
        return await withStall(modelStallMs, 'model', (signal) => runAgentStep({ router: used, ...input, messages: recentScreens(input.messages), abortSignal: signal, now: (shownNow ??= now()), nowAfterSaid: true }));
      } finally {
        clearInterval(beat);
      }
    },
    /** 컨테이너를 새로 띄워도 이어지는 값 가리기 표시. */
    vaultMark: (): VaultMark | undefined => (d.session?.vault ? d.session.vault.mark() : resumeRequestId ? d.resume?.state.vaultMark : undefined),
    noStepYet: async (): Promise<boolean> => (await db.select({ seq: taskSteps.seq }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).limit(1)).length === 0,
    /** 새 컨테이너로 다시 해도 되면 true. 이미 단계를 했으면 주문이 두 번 나갈 수 있어 하지 않는다. */
    restart: async (at: string): Promise<boolean> => {
      if (d.restarted || !(await d.noStepYet())) return false;
      d.restarted = true;
      logFailure('task_start_stalled', { taskId, at }, new StalledError('첫 단계 앞에서 멈춰 컨테이너를 새로 띄운다', at));
      await db.update(tasks).set({ heartbeatAt: now() }).where(eq(tasks.id, taskId));
      return true;
    },
    /** 컴퓨터를 내리기 직전에 로그인 상태를 남긴다. */
    keepLogin: async (): Promise<void> => {
      if (!d.session || !d.loginState) return;
      let at = 'login_state_save';
      const save = (signal: AbortSignal) => d.loginState!.save({ signal, onStep: (step) => (at = `login_state_save:${step}`) });
      await withStall(deps.loginStateSaveMs ?? DEFAULT_LOGIN_STATE_SAVE_MS, () => at, save).catch((le) => logFailure('login_state_not_saved', { taskId, ...(le instanceof StalledError ? { at: le.at } : {}) }, le));
    },
    openSession: async (): Promise<ComputerSession> => {
      try {
        const noSeat = busy ? await busy.take() : null;
        if (noSeat) throw new SeatFullError(noSeat);
        // 부르는 쪽이 job 을 미룰 수 있으면 여기서 기다리지 않는다. 이미 연 적이 있는 job 이 새로 띄울 때는 기다린다.
        const opened = await withStall(stallMs, 'open', () => deps.computer.open({ taskId, userId, ...(busy && !d.restarted ? { busyWaitMs: 0 } : {}), ...(d.login ? { login: d.login.screen } : {}) }));
        // 컨테이너를 새로 띄워도 값 가리기·화면 사진 거절은 이어진다.
        if (d.resume?.state.vaultMark && resumeRequestId) opened.vault?.restoreMark(d.resume.state.vaultMark);
        if (request?.kind === 'vault') opened.vault?.blockScreenshot();
        // 주소 찾기는 공개 페이지만 읽는다: 저장한 로그인을 되살리지 않는다.
        if (!peer && !handoff?.find && deps.loginStates && opened.vault) {
          // 되살린 로그인은 사이트에서 누른 것과 같이 센다(명세 §7).
          const onRestore = (): void => {
            s.everTouched = true;
            if (s.permitted) s.touchedAfterAnswer = s.acted = true;
          };
          // 로그인 카드로 시작한 작업이면 그 지켜보기를 다시 켠다(명세 11 §10).
          const onSaved = (domain: string) => resumeAfterLogin({ db, redis, now }, { userId, taskId, domain });
          const keeping = { store: deps.loginStates, vault: opened.vault, db, redis, userId, title: task.title ?? '작업', now, onRestore, onSaved };
          d.loginState = await withStall(startStallMs, 'login_state_watch', () => keepLoginState(keeping)).catch((le) => (logFailure('login_state_unavailable', { taskId }, le), null));
        }
        if (deps.live) await watchSession(redis, deps.live, taskId, opened);
        return opened;
      } catch (e) {
        // 여는 도중 멈췄으면 여는 쪽이 자기 흔적을 못 지우니 여기서 뒷정리를 부탁한다.
        if (e instanceof StalledError) await deps.computer.cleanup?.({ taskId }).catch(() => {});
        if (e instanceof ComputerStuckError) {
          if (await d.restart(e.at)) return d.openSession();
          if (d.restarted) throw new StartStalledError(e.message, e.at);
        }
        throw new ComputerOpenError(e);
      }
    },
    /** 오늘 예약 작업의 컴퓨터 횟수를 다 썼는가. */
    computerUsedUp: async (): Promise<boolean> => runId !== null && (await computerRunsOfDay(db, { userId, runId, taskId })) >= COMPUTER_RUNS_PER_DAY,
    /** 컴퓨터 도구를 부르기 앞에 칸과 컴퓨터를 잡는다. 지금 못 잡으면 그 까닭을 낸다(작업은 줄에서 기다린다). */
    claimComputer: async (): Promise<NoSlot | null> => {
      if (!busy || d.session || d.computerGone || (await d.computerUsedUp())) return null;
      try {
        d.session = await d.openSession();
        return null;
      } catch (e) {
        if (!(e instanceof ComputerOpenError)) throw e;
        if (e.cause instanceof SeatFullError) return e.cause.why;
        if (!busy.giveUp && e.cause instanceof LauncherError && e.cause.code === 'busy') return 'busy';
        throw e;
      }
    },
    /** 컨테이너를 로그인 상태만 남기고 내린다. 이 작업에서는 다시 열지 않는다. */
    dropComputer: async (): Promise<void> => {
      d.computerGone = true;
      await d.keepLogin();
      await d.session?.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
      d.session = null;
    },
    /**
     * 컴퓨터 도구 하나. 첫 단계 앞의 누르기·입력이 아닌 도구는 짧은 한도를 두고, 넘으면 새 컨테이너에서 한 번 더 한다.
     */
    runTool: async (call: AgentCall, seq: number, isAction: boolean, gate?: PressGate, file?: UploadFile): Promise<ToolOutcome> => {
      const failed = (text: string) => ({ ok: false, label: stepLabel(call.name, call.input, { failed: true }), text });
      if (d.computerGone) return failed(COMPUTER_CLOSED_TEXT);
      if (!d.session) {
        if (await d.computerUsedUp()) {
          s.computerDenied = true;
          return failed(COMPUTER_LIMIT_TEXT);
        }
        d.session = await d.openSession();
      }
      const first = !isAction && (await d.noStepYet());
      const current = d.session!;
      const where = (): string => `tool:${call.name}${current.waitingAt ? `:${current.waitingAt()}` : ''}`;
      try {
        return await withStall(first ? startStallMs : stallMs, where, () => ((d.attempting ||= isAction), current.run(call.name, call.input, { seq, ...(gate ? { gate } : {}), ...(file ? { file } : {}) })));
      } catch (cause) {
        // 값을 가리려고 물은 것이 돌아오지 않았다: 멈춤으로 보고, 어느 호출이었는지 남긴다(#337).
        const e = cause instanceof PageStalledError ? new StalledError(cause.message, `tool:${call.name}:redact:${cause.at}`) : cause;
        if (!first || !(e instanceof StalledError)) throw e;
        // 멈춘 브라우저의 상태는 남기지 않는다(저장도 같이 멈춘다).
        d.loginState = null;
        if (!(await d.restart(e.at))) throw new StartStalledError(e.message, e.at);
        d.session = null;
        await current.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
        d.session = await d.openSession();
        if (d.login) await openLogin(d);
        return d.runTool(call, seq, isAction, gate, file);
      }
    },
  };
  return d;
}
