// 네이버 메일 설정 맡기기(명세 21 §10). 모델 없이 정해진 스크립트로 한다. 앱 비밀번호는 이 파일 안의 값으로만
// 지나가고 만들자마자 부탁한 휴대폰의 키로 잠근다. 단계 기록·카드·말풍선·로그·DB 에 싣지 않는다. 로그인·승인은 화면을 사용자에게 넘긴다.
import { logFailure, SYSTEM_BODY_FLAG } from '@pickle/agent';
import type { NaverSetup, SetupStop } from '@pickle/computer';
import { taskSteps } from '@pickle/db';
import { isSuspended, postMessage, publishStatus } from '@pickle/events';
import { emit } from '@pickle/core/connect/events.js';
import { dropSealedSetup, markSetupPressed, putSealedSetup } from '@pickle/core/connect/setupSealed.js';
import { SETUP_LEFTOVER_MAYBE_TEXT, SETUP_LEFTOVER_TEXT } from '@pickle/core/connect/setupTask.js';
import { takeCancel } from '@pickle/core/task/interrupt.js';
import { DEFAULT_PERMISSION_LIMITS } from '@pickle/core/task/permission.js';
import { transitionTask } from '@pickle/core/task/taskState.js';
import { NAVER_SETUP_SEAL_INFO, NAVER_SETUP_TTL_SECONDS } from '@pickle/protocol';
import { hpkeSeal } from '@pickle/vault';
import { StoppedError } from './loop/base.js';
import type { Desk } from './loop/desk.js';
import type { State } from './loop/state.js';
import { viewOf } from '../task/liveView.js';
import { awaitTakeover, endTakeover, forgetLive, liveNow, openTakeover } from '../task/takeover.js';

export const APP_PASSWORD_NAME = 'Pickle';

const LOGIN_ASK = '네이버에 로그인해 주세요. 휴대폰 승인이나 비밀번호 확인이 나오면 함께 해 주세요. 끝나면 「완료」를 눌러 주세요.';
const TWO_FACTOR_ASK =
  '2단계 인증이 꺼져 있어요. 켜면 새 기기에서 로그인할 때 휴대폰 확인이 더해지고, 애플리케이션 비밀번호를 만들 수 있어요. 켜시려면 이 화면에서 켠 뒤 「완료」를, 원하지 않으면 「그만두기」를 눌러 주세요.';

const MANUAL = '연결 카드의 「앱 비밀번호 직접 입력하기」로 해 주세요.';
const HALT_TEXT = {
  mismatch: `네이버 설정 화면이 예상과 달라 멈췄어요. ${MANUAL}`,
  after_press: `「만들기」를 누른 뒤 설정 화면이 예상과 달라 멈췄어요. ${MANUAL}`,
  two_factor_off: `2단계 인증이 꺼져 있어 애플리케이션 비밀번호를 만들지 않았어요. ${MANUAL}`,
  timeout: '기다리는 동안 답이 없어 설정을 멈췄어요.',
  dismissed: '네이버 메일 설정을 그만뒀어요.',
  stopped: `설정을 이어 갈 수 없어 멈췄어요. ${MANUAL}`,
} as const;
const DONE_TEXT = '애플리케이션 비밀번호를 만들어 휴대폰으로 보냈어요. 휴대폰이 저장한 뒤 메일함 접근을 확인하고, 시험 메일은 보내지 않아요. 2단계 인증을 끄면 애플리케이션 비밀번호가 지워져 연결이 끊겨요. 애플리케이션 비밀번호는 채팅으로 보내지 마세요.';
const OPEN_TEXT = '앱을 열면 네이버 메일 연결을 마쳐요. 10분 안에 열어 주세요.';

/** 끝내 하지 못했다. 까닭은 고정 문구다. */
class Halt extends Error {
  constructor(readonly text: string, readonly byUser = false) {
    super('naver_setup_halt');
  }
}

export async function runNaverSetup(d: Desk, s: State): Promise<void> {
  const feature = d.deps.features?.deps;
  const urls = feature?.connect.naverSetup;
  const live = d.deps.live;
  const call = d.handoff!.calls[0]!;
  const { connectionId = null, publicKey } = (call.input ?? {}) as { connectionId?: string | null; publicKey?: string };
  // 컴퓨터를 열기 전에 막는다(그래프를 거치지 않아 그쪽 검사가 닿지 않는다).
  if (await isSuspended(d.db, d.userId)) throw new Error('정지한 계정이다');
  try {
    if (!feature || !urls || !live || !publicKey) throw new Halt(HALT_TEXT.mismatch);
    d.session ??= await d.openSession();
    const session = d.session;
    const target = session.takeover;
    if (!session.setup || !target) throw new Halt(HALT_TEXT.mismatch);
    const script: NaverSetup = session.setup(urls);

    const note = async (label: string): Promise<void> => {
      const seq = ++s.seq;
      const at = d.now();
      await d.db.insert(taskSteps).values({ taskId: d.taskId, seq, tool: call.name, label, input: {}, startedAt: at, endedAt: at });
      await d.patch([{ op: 'add', path: '/steps/-', value: { seq, tool: call.name, label } }, { op: 'replace', path: '/currentLabel', value: label }]);
    };

    /** 화면을 넘기고 기다린다. 마친 것이 아니면 던진다. */
    const handOver = async (reason: string): Promise<void> => {
      const { redis, db, userId, taskId, now } = d;
      const limits = { ...DEFAULT_PERMISSION_LIMITS, ...d.deps.permission };
      const view = viewOf(session);
      await view?.stop();
      const askedAt = now();
      const timed = await liveNow(db, live);
      const asked = await openTakeover({ db, redis }, timed, limits, { userId, taskId, taskCardId: d.card.id, callId: call.id, reason, target, byUser: false, seq: ++s.seq, keep: async () => {}, now: askedAt });
      if (!asked) {
        if (await takeCancel(db, taskId)) throw new StoppedError();
        throw new Halt(HALT_TEXT.stopped);
      }
      await d.follow();
      await publishStatus(redis, userId, null);
      void d.push.sendPermissionRequest({ ...asked.push, ttlMs: Math.min(timed.holdSeconds * 1000, asked.capAt.getTime() - askedAt.getTime()) }).catch(() => {});
      d.deps.onHeld?.();
      const { requestId, run, capAt } = asked;
      const ended = await awaitTakeover({ db, redis }, live, { taskId, requestId, capAt, target, pollMs: limits.pollMs, now, stop: d.deps.stop, alive: session.alive?.bind(session) });
      if (ended.result === 'done' || ended.result === 'dismissed') await endTakeover(live, { taskId, requestId, target, run }, redis);
      else {
        await live.stream.stop(target.endpoint).catch(() => {});
        await live.host.detachLive(taskId).catch(() => {});
        await forgetLive(redis, requestId);
      }
      if (ended.result === 'cancelled' || (await takeCancel(db, taskId))) throw new StoppedError();
      if (ended.result === 'timeout') throw new Halt(HALT_TEXT.timeout);
      if (ended.result === 'dismissed') throw new Halt(HALT_TEXT.dismissed, true);
      if (ended.result === 'lost') throw new Halt(HALT_TEXT.stopped);
      // 기다린 시간은 경과 시간에서 뺀다.
      s.startedAt = new Date(s.startedAt.getTime() + (now().getTime() - askedAt.getTime()));
      if (!(await transitionTask(db, taskId, 'running', { startedAt: s.startedAt }))) throw new StoppedError();
      await d.patch([{ op: 'replace', path: '/status', value: 'running' }, { op: 'replace', path: '/startedAt', value: s.startedAt.toISOString() }]);
      await publishStatus(redis, userId, d.task.title ?? null);
    };

    /** 한 단계. 사용자의 차례면 두 번까지 넘긴다. */
    const step = async <T>(run: () => Promise<T | SetupStop>, ask = LOGIN_ASK): Promise<T> => {
      for (let asked = 0; ; asked += 1) {
        if (await takeCancel(d.db, d.taskId)) throw new StoppedError();
        const out = await run();
        if (out === 'needs_user' && asked < 2) await handOver(ask);
        else if (out === 'needs_user' || out === 'mismatch') throw new Halt(HALT_TEXT.mismatch);
        else return out;
      }
    };

    const { email } = await step(() => script.enableMail());
    await note('IMAP/SMTP 를 켰어요');
    let two = await step(() => script.twoFactor());
    if (two === 'off') {
      await handOver(TWO_FACTOR_ASK);
      two = await step(() => script.twoFactor());
      if (two === 'off') throw new Halt(HALT_TEXT.two_factor_off);
    }
    await note('2단계 인증을 확인했어요');

    // 값이 보일 수 있는 단계: 화면 보기를 끄고, 값을 읽자마자 잠그고 화면을 닫는다.
    await viewOf(session)?.stop();
    // 누른 뒤에는 다시 돌지 않는다(비밀번호가 하나 더 생긴다). `made` 는 값까지 읽었다.
    let pressed = false;
    let made = false;
    const pressing = async (): Promise<void> => {
      await markSetupPressed(d.redis, d.userId, d.taskId);
      pressed = true;
    };
    try {
      const sealed = await step(async () => {
        const out = await script.createAppPassword(APP_PASSWORD_NAME, pressing);
        await viewOf(session)?.stop();
        if (typeof out === 'string') {
          if (pressed) throw new Halt(HALT_TEXT.after_press);
          return out;
        }
        made = true;
        const { enc, ct } = hpkeSeal(Buffer.from(publicKey, 'base64url'), NAVER_SETUP_SEAL_INFO, `${d.userId}\n${d.taskId}`, Buffer.from(out.password));
        return { enc: enc.toString('base64url'), ct: ct.toString('base64url') };
      });
      await script.leave();
      await note('애플리케이션 비밀번호를 만들었어요');
      // 만드는 사이에 온 취소: 넘기지 않는다.
      if (await takeCancel(d.db, d.taskId)) throw new StoppedError();
      // 만료를 알리는 일을 먼저 건다. 넣은 뒤 worker 가 죽어도 알린다.
      await feature.queues.connect.add('naver_setup_expire', { kind: 'naver_setup_expire', userId: d.userId, taskId: d.taskId }, { delay: NAVER_SETUP_TTL_SECONDS * 1000 });
      await putSealedSetup(d.redis, { userId: d.userId, taskId: d.taskId, cardId: d.card.id, sealed: { ...sealed, email, connectionId } });
      // 넣는 사이에 온 취소.
      if (await takeCancel(d.db, d.taskId)) {
        await dropSealedSetup(d.redis, d.userId, d.taskId);
        throw new StoppedError();
      }
    } catch (e) {
      // 네이버에 만든 비밀번호가 남았거나 남았을 수 있다.
      if (pressed) await tell(d, made ? SETUP_LEFTOVER_TEXT : SETUP_LEFTOVER_MAYBE_TEXT, 'leftover');
      throw e;
    } finally {
      await script.leave();
    }
    await close(d, null);
    await emit({ db: d.db, redis: d.redis }, d.userId, 'connection.updated', { connectionId: connectionId ?? '', naverSetup: d.taskId });
    await d.notify(true, OPEN_TEXT);
  } catch (e) {
    if (!(e instanceof Halt)) throw e;
    await close(d, e);
  }
}

async function tell(d: Desk, text: string, key: string): Promise<void> {
  const { db, redis, userId, taskId } = d;
  await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text, [SYSTEM_BODY_FLAG]: true, taskCardId: d.card.id }, clientId: `task-${key}:${taskId}` }).catch((e) => logFailure('naver_setup_not_told', { taskId }, e));
}

async function close(d: Desk, halt: Halt | null): Promise<void> {
  await tell(d, halt?.text ?? DONE_TEXT, 'final');
  const finishedAt = d.now();
  const closed = await d.close('succeeded', { finishedAt, ...(halt && !halt.byUser ? { errorCode: 'unable' } : {}) }, [
    ...(halt ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
    ...(halt && !halt.byUser ? [{ op: 'add' as const, path: '/unable', value: true }] : []),
    { op: 'replace', path: '/status', value: 'succeeded' },
    { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
  ]);
  if (closed && halt && !halt.byUser) await d.notify(false, halt.text, true);
}
