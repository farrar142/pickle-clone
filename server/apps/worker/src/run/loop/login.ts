/**
 * MCP 서버에 로그인만 하는 연결 작업(명세 23 §6·§7): 인가 주소를 코드가 열고, 돌아오는 주소의 `code` 를 가로채 교환한다.
 * 인가 주소와 `code` 는 모델 입력·로그·작업 단계에 싣지 않는다. 결과 말은 서버의 고정 문구뿐이다.
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ASK_PERMISSION, logFailure, SYSTEM_BODY_FLAG } from '@pickle/agent';
import { postMessage } from '@pickle/events';
import type { LoginTask } from '@pickle/core/base/feature.js';
import { UNABLE_TEXT } from '@pickle/core/base/texts.js';
import { pendingInterrupt, sealTask } from '@pickle/core/task/interrupt.js';
import { McpStopped } from '@pickle/core/mcp/connectTask.js';
import type { ConsentData } from '@pickle/core/task/consent.js';
import type { LoginScreen } from '../../computer/computer.js';
import { consentWait, mayExchange, returnedConsent, type PendingConsent } from './consent.js';
import type { Desk } from './desk.js';
import { openLogin } from './loginOpen.js';
import type { Step } from './route.js';
import type { State } from './state.js';
import { cardPause } from './wait.js';

/** 모델이 아무것도 부르지 않고 멈췄을 때, 늦게 따라오는 되돌아오기를 기다리는 한도. */
export const LATE_REDIRECT_MS = 5_000;

export interface LoginRun {
  task: LoginTask;
  screen: LoginScreen;
  /** 지금 연 흐름의 `state`. */
  state: string;
  /** 가로챈 답. 첫 하나만 받는다. */
  got: { code: string; iss?: string } | null;
  /** 로그인 서버가 거절하고 돌려보냈다. */
  refused: boolean;
  /** 컨테이너가 내려간 뒤 새로 연 job 이다. */
  reopened: boolean;
  /** 만료한 흐름을 한 번 다시 열었다. */
  retried: boolean;
  /** 지금 흐름의 인가 요청 scope 와 서버가 지원한다고 한 scope. */
  requested: string[];
  supported: string[];
  /** 권한을 주는 「허락」이 붙은 흐름: 그 `state` 와 그때 넣은 아이디. 동의 화면 없이 돌아온 카드의 것이면 `returned` 에 그 카드의 scope. */
  allowed: { state: string; account: string | null; returned?: string[] } | null;
  /** 방금 받은 「허락」. 같은 누름을 한 번 지나가게 한다. */
  live: ConsentData | null;
  /** 누름 관문이 막아 이제 띄울 허락 카드. */
  pending: PendingConsent | null;
  /** 끝난 모양. `told` 는 실패를 이미 알렸다. */
  outcome: 'connected' | 'told' | { error?: unknown } | null;
  /** 답이 잡힐 때까지 [ms] 까지 기다린다. */
  wait(ms: number): Promise<void>;
}

export function loginRun(task: LoginTask, reopened: boolean): LoginRun {
  const landed = new AbortController();
  const back = new URL(task.redirectUri);
  const run: LoginRun = {
    task,
    state: '',
    got: null,
    refused: false,
    reopened,
    retried: false,
    requested: [],
    supported: [],
    allowed: null,
    live: null,
    pending: null,
    outcome: null,
    screen: {
      deny: task.deny,
      capture: (url, document) => {
        if (!URL.canParse(url)) return false;
        const u = new URL(url);
        if (u.origin !== back.origin || u.pathname !== back.pathname) return false;
        // 이 주소로 가는 요청은 무엇이든 보내지 않는다. 답으로는 지금 흐름의 첫 화면 이동만 받는다.
        if (document && run.state && u.searchParams.get('state') === run.state && !run.got && !run.refused) {
          const code = u.searchParams.get('code');
          const iss = u.searchParams.get('iss');
          if (code) run.got = { code, ...(iss === null ? {} : { iss }) };
          else run.refused = true;
          landed.abort();
        }
        return true;
      },
    },
    wait: async (ms) => {
      await sleep(ms, undefined, { signal: landed.signal }).catch(() => {});
    },
  };
  return run;
}

/** 동의 화면 없이 돌아왔다: 그 `code` 를 버리고 허락 카드를 띄운다. */
async function askReturned(d: Desk, s: State): Promise<Step> {
  d.login!.got = null;
  const wait = consentWait(d, await returnedConsent(d));
  s.seq += 1;
  return d.suspend(cardPause(d, s, { id: `consent-${randomUUID()}`, name: ASK_PERMISSION, input: {} }, wait, [], () => 'think'));
}

/** 생각 앞에서 본다: 답을 잡았으면 교환하고 끝낸다. 더 할 것이 없으면 다음 단계, 아직이면 null. */
export async function settleLogin(d: Desk, s: State): Promise<Step | null> {
  const run = d.login!;
  if (!run.outcome && !run.got && !run.refused) return null;
  // 교환 관문: 허락받지 않은 흐름의 `code` 는 교환하지 않는다(누름 관문과 따로 본다). 카드로 멈춰야 하므로 봉인 앞에서 본다.
  if (!run.outcome && run.got && !run.refused && !(await mayExchange(d))) return (await pendingInterrupt(d.db, d.taskId)) ? 'think' : askReturned(d, s);
  // 그사이 온 말이 있으면 먼저 받는다.
  if (!(await sealTask(d.db, d.taskId))) return 'think';
  if (!run.outcome && run.refused) run.outcome = { error: new McpStopped('refused') };
  if (!run.outcome && run.got) {
    try {
      const done = await run.task.finish({ state: run.state, ...run.got });
      if (done === 'no_flow' && !run.retried) {
        // 흐름이 만료됐다. 로그인해 둔 화면이면 새 흐름은 바로 돌아온다.
        run.retried = true;
        await openLogin(d);
        return 'think';
      }
      run.outcome = done === 'connected' ? 'connected' : done === 'failed' ? 'told' : {};
    } catch (e) {
      logFailure('login_not_finished', { taskId: d.taskId }, e);
      run.outcome = { error: e };
    }
  }
  run.outcome ??= {};
  return 'finish';
}

/** 연결 작업을 닫는다. 연결됐다는 말은 연결이 저장되며 따로 나간다. */
export async function finishLogin(d: Desk): Promise<void> {
  const { db, redis, userId, taskId } = d;
  const run = d.login!;
  const outcome = run.outcome ?? {};
  const ok = outcome === 'connected';
  let said = `${run.task.name}에 연결했어요`;
  if (typeof outcome === 'object') {
    said = await run.task.failedText(outcome.error);
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: said, [SYSTEM_BODY_FLAG]: true, taskCardId: d.card.id }, clientId: `task-final:${taskId}` });
  } else if (outcome === 'told') said = `${run.task.name}에 연결하지 못했어요`;
  const finishedAt = d.now();
  const closed = await d.close('succeeded', { finishedAt, ...(ok ? {} : { errorCode: 'unable' }) }, [
    ...(ok ? [] : [{ op: 'add' as const, path: '/declined', value: true }, { op: 'add' as const, path: '/unable', value: true }]),
    { op: 'replace', path: '/status', value: 'succeeded' },
    { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
  ]);
  if (closed) await d.notify(ok, ok ? said : `${UNABLE_TEXT} · ${said.replace(/\n/g, ' ')}`, !ok);
}
