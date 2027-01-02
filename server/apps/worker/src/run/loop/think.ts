import { promptClean } from '@pickle/core/base/sample.js';
/** 생각: 그 사이 온 사용자의 말을 받고 모델을 한 번 부른다. */
import { setTimeout as sleep } from 'node:timers/promises';
import { eq, and } from 'drizzle-orm';
import { messages, pickles, tasks, users, notRewound } from '@pickle/db';
import { ASK_PERMISSION, ATTACHMENT_GUIDE, CHOOSE_LOGIN_METHOD, CONFIRM_ON_DEVICE, END_DECLINED, isVaultRequestName, REPORT_PROGRESS, buildLoginPrompt, buildSystemPrompt, computerToolSet, loginToolSet, declineToolSet, progressNudge, progressToolSet, hitsNever, pcToolSet, permissionToolSet, screenToolSet, takeoverToolSet, noResultAnswer, onlyNowSentence, usePcToolSet, vaultToolSet, withoutInternalMarks } from '@pickle/agent';
import { isSuspended, ensureUsage, lastSaid, neverTexts, usageStanding, userLocale, waitNonePending } from '@pickle/events';
import { sealTask, takeInterrupt } from '@pickle/core/task/interrupt.js';
import { promptState } from '@pickle/core/chat/promptState.js';
import { confirmedAppointments } from '@pickle/core/base/appointments.js';
import { joinMarks, markTask } from '@pickle/core/base/marks.js';
import { pcTabsOf } from '../../pc/pc.js';
import { ANSWER_NOW, changeNotice, NO_RESULT_TEXT } from '@pickle/core/base/texts.js';
import { vaultSecrets } from '@pickle/core/purchase/vaultInput.js';
import { anywhereItems } from '@pickle/core/purchase/vaultAnywhere.js';
import { RUN_LIMIT_MS } from '@pickle/core/schedule/taskRun.js';
import { DEFAULT_PERMISSION_LIMITS, requestCount } from '@pickle/core/task/permission.js';
import { languageOf } from '@pickle/protocol';
import { REPEATED_TURNS_MAX, StepLimitError, StoppedError, TimeLimitError, UsageOverError } from './base.js';
import type { Desk } from './desk.js';
import { McpStopped } from '@pickle/core/mcp/connectTask.js';
import { LATE_REDIRECT_MS, settleLogin } from './login.js';
import { route, type Step } from './route.js';
import { userAsked, userCall, userRoom } from './userTakeover.js';
import type { State } from './state.js';

/** 작업을 맡긴 말. 그 뒤에 온 다른 말은 이 작업의 답 언어를 바꾸지 않는다. 말에서 온 작업이 아니면 null. */
async function askedWith({ db, task }: Desk): Promise<string | null> {
  if (!task.messageId) return null;
  const [m] = await db.select({ body: messages.body }).from(messages).where(and(eq(messages.id, task.messageId), notRewound));
  return (m?.body as { text?: string } | undefined)?.text || null;
}

/** 이 작업의 답과 기록을 개선용 표본에서 뺀다. */
const spoil = ({ db, taskId }: Desk) => db.update(tasks).set({ sampleOk: false }).where(and(eq(tasks.id, taskId), eq(tasks.sampleOk, true)));

/** 이 도구만 쓴 작업은 연결한 계정·휴대폰·기억·금고를 읽지 않았다. */
const unread = (name: string): boolean => name in computerToolSet() || name in permissionToolSet() || name in declineToolSet() || name in progressToolSet();

/** 모델을 부를 때마다 다시 만든다: 작업 중에 바뀐 자율 수준이 다음 호출부터 반영된다(둘째 조각 명세 §6). */
async function systemNow(d: Desk, said: string): Promise<string> {
  const { db, userId, taskId, task, deps, pcMode, screen, vault, feature } = d;
  const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (d.peer || d.login) await spoil(d);
  // 연결 작업의 프롬프트에는 로그인에 드는 것만 넣는다: 기록·지난 작업·연 주소는 넣지 않는다.
  if (d.login) {
    const [p] = await db.select({ name: pickles.name }).from(pickles).where(eq(pickles.userId, userId));
    return buildLoginPrompt({ pickleName: p?.name ?? '피클', server: d.login.task.name, secrets: vault ? await vaultSecrets(db, userId) : [], reopened: d.login.reopened });
  }
  // 부탁 작업의 프롬프트에는 기록·지난 작업·연 주소·대기 중 카드·비밀 목록·예외를 넣지 않는다.
  if (d.peer) {
    const [p] = await db.select({ name: pickles.name }).from(pickles).where(eq(pickles.userId, userId));
    return buildSystemPrompt({ userName: u?.name ?? '사용자', pickleName: p?.name ?? '피클', said: u?.locale ?? 'ko', locale: u?.locale, computer: true, progress: true, autonomy: 'ask_always', peerRequest: task.title ?? '부탁', country: u?.country, ...(deps.live ? { takeover: true } : {}) });
  }
  const { pickleName, speechStyle, autonomy, rules, records, addresses, waiting, marks } = await promptState(db, userId, taskId, { originsOnly: d.pcAllowed });
  await markTask(db, taskId, joinMarks(marks, feature.marks));
  const appointments = await confirmedAppointments(db, userId, d.now(), d.handoff?.appointments ?? []);
  if (pcMode) d.pcTabs = await pcTabsOf(db, deps.pc!, userId, taskId);
  const [own] = await db.select({ allowQuote: tasks.allowQuote }).from(tasks).where(eq(tasks.id, taskId));
  const never = own?.allowQuote ? await neverTexts(db, userId, 'anyone') : [];
  const allowQuote = own?.allowQuote?.split('\n').filter((line) => !hitsNever(line, never)).join(' ');
  const secrets = vault ? (await vaultSecrets(db, userId)).filter((s) => !(d.outside && s.kind === 'info')) : [];
  if (pcMode || task.fromCallId || task.fromSuggestion || d.runId || !promptClean(feature.plainGuides, [records, addresses, waiting, appointments, secrets])) await spoil(d);
  return buildSystemPrompt({ said: languageOf(said, u?.locale) ?? u?.locale ?? 'ko', locale: u?.locale, country: u?.country, ...(allowQuote ? { allowQuote } : {}), appointments, userName: u?.name ?? '사용자', pickleName, speechStyle, ...(d.usage ? { usage: d.usage } : {}), computer: true, progress: true, autonomy, rules, records, addresses, waiting, connected: feature.connected, guides: [...feature.guides, ...(d.attachments ? [ATTACHMENT_GUIDE] : [])], ...(task.fromCallId ? { fromCall: true } : {}), ...(task.fromSuggestion ? { fromSuggestion: true } : {}), ...(pcMode ? { pc: true, pcTabs: d.pcTabs, ...(screen ? { screen } : {}), ...(deps.vault ? { pcSecrets: (await anywhereItems(db, userId, d.now())).map((i) => i.label) } : {}) } : {}), ...(deps.live && !pcMode ? { takeover: true } : {}), // 바깥 신호가 시작시킨 일에는 개인 정보를 싣지 않는다.
    ...(vault ? { vault: { secrets } } : {}) });
}

const toolsNow = (d: Desk) =>
  d.login
    ? loginToolSet(!!d.vault)
    : d.pcMode
    ? { ...pcToolSet(d.pcTabs), ...(d.screen ? screenToolSet(d.screen.images) : {}), ...usePcToolSet(), ...takeoverToolSet(), ...permissionToolSet(), ...declineToolSet(), ...progressToolSet(), ...d.feature.tools, ...d.attachments?.tools }
    : { ...computerToolSet(), ...permissionToolSet(), ...declineToolSet(), ...progressToolSet(), ...(d.vault ? vaultToolSet() : {}), ...(d.deps.live ? takeoverToolSet() : {}), ...(d.pcAllowed ? usePcToolSet() : {}), ...d.feature.tools, ...d.attachments?.tools };

/** 답을 마무리하기 전: 자리가 날 때까지 기다린다. 뜻이 사라지거나 그만두라는 말이 오면 그만 기다린다. */
async function waitForRoom(d: Desk): Promise<boolean> {
  const pollMs = d.deps.permission?.pollMs ?? DEFAULT_PERMISSION_LIMITS.pollMs;
  for (;;) {
    const room = await userRoom(d);
    if (room !== 'busy') return room === 'open';
    if (d.deps.stop?.aborted || (await d.heard())) return false;
    await d.db.update(tasks).set({ heartbeatAt: d.now() }).where(eq(tasks.id, d.taskId));
    await sleep(pollMs);
  }
}

export async function think(d: Desk, s: State): Promise<Step> {
  const { db, redis, userId, taskId } = d;
  const note = await takeInterrupt(db, taskId);
  const said = d.peer ? '' : ((await askedWith(d)) ?? (await lastSaid(db, userId)));
  d.system = await systemNow(d, said);
  if (note?.kind === 'cancel') throw new StoppedError();
  if (note) {
    s.messages.push({ role: 'user', content: changeNotice(note.texts) });
    s.changedAt = d.now();
    s.mustAsk ||= s.permitted;
    s.limitRefused = false;
    s.stepBase = s.seq;
    s.modelCalls = 0;
    s.askBase = await requestCount(db, taskId, 'permission');
    s.declined = s.gaveUp = false;
    s.refusedIdle = false;
    s.changed = true;
  }
  if (d.runId && d.now().getTime() - s.startedAt.getTime() > RUN_LIMIT_MS) throw new TimeLimitError('예약한 작업의 시간 한도를 넘었다');
  if (d.login) {
    const settled = await settleLogin(d, s);
    if (settled) return settled;
  }
  if (!d.askTried && (await userAsked(d))) {
    // 모델을 부르는 사이에는 한 번만 연다: 못 열면 모델이 잇고 다음에 다시 본다.
    d.askTried = true;
    s.pending = [userCall(s.seq)];
    await spoil(d);
    return 'takeover';
  }
  const lang = languageOf(said, await userLocale(db, userId));
  // 서버의 안내는 이번 호출에만 싣는다: 바깥 글이 담긴 도구 결과와 섞지 않고 이력에도 남기지 않는다.
  const nudge = d.login ? null : progressNudge(s.messages);
  const ask = { system: d.system, messages: nudge ? [...s.messages, { role: 'user' as const, content: nudge }] : s.messages, tools: toolsNow(d), ...(lang && lang !== 'ko' ? { said: lang } : {}) };
  if (s.modelCalls >= d.maxModelCalls) throw new StepLimitError(`모델 호출이 ${d.maxModelCalls}번을 넘는다`);
  // 정지한 계정의 작업은 다음 단계에서 멈춘다.
  if (await isSuspended(db, userId)) throw new Error('정지한 계정이다');
  // 멈출 자리에서, 내가 시작한 작업은 「티켓 자동 사용」을 켰으면 한 장을 쓰고 잇는다. 예약·자동화는 쓰지 않는다.
  if ((await usageStanding(db, userId, d.now())) === 'over' && (d.runId || !(await ensureUsage(db, redis, userId, d.now())))) throw new UsageOverError('하루 사용량이 150% 에 닿았다');
  s.modelCalls += 1;
  let step = await d.askModel(ask);
  // 연결 작업이 아무것도 부르지 않으면 더 할 수 있는 것이 없다. 모델의 말은 싣지 않는다.
  if (d.login && step.calls.length === 0) {
    await d.login.wait(d.deps.lateRedirectMs ?? LATE_REDIRECT_MS);
    const settled = await settleLogin(d, s);
    if (settled) return settled;
    if (!(await sealTask(db, taskId))) return 'think';
    // 카드로 못 푸는 화면(캡차·패스키만 남은 화면)이다.
    d.login.outcome = { error: new McpStopped('blocked') };
    return 'finish';
  }
  // 「[지금]」 줄에 답했거나 다음 할 일만 물었으면 결과를 다시 묻는다. 또 그러면 하지 못한 것이다.
  const empty = () => step.calls.length === 0 && (onlyNowSentence(step.text, said) || noResultAnswer(step.text, said, d.now()));
  if (empty()) step = await d.askModel({ ...ask, messages: [...s.messages, { role: 'user', content: ANSWER_NOW }] });
  const hadNoResult = s.noResult;
  if (empty()) {
    s.noResult = true;
    step = { ...step, text: NO_RESULT_TEXT, responseMessages: [] };
  }
  d.askTried = false;
  const before = s.messages.length;
  s.messages.push(...step.responseMessages);
  if (!step.calls.every((c) => unread(c.name))) await spoil(d);
  s.truncated = step.truncated;
  if (step.calls.length === 0) {
    // 답을 만드는 사이에 넘겨받겠다고 했으면 그 답은 버리고 넘긴다. 다녀와서 다시 답한다.
    const waitFrom = d.now().getTime();
    const room = !d.askRefused && (await waitForRoom(d));
    // 기다린 시간은 경과 시간에서 뺀다(예약 작업의 시간 한도).
    s.startedAt = new Date(s.startedAt.getTime() + (d.now().getTime() - waitFrom));
    if (room) {
      // 버리는 답은 이력에서도 뺀다: 못 넘기고 다시 부를 때 답으로 끝난 이력이 남지 않는다.
      s.messages.length = before;
      s.noResult = hadNoResult;
      s.truncated = false;
      s.pending = [userCall(s.seq)];
      d.askTried = true;
      await spoil(d);
      return 'takeover';
    }
    // 답을 만드는 사이에 온 말이 있으면 그 답은 버리고 말을 받아 다시 한다.
    await waitNonePending(redis, 'judging', userId, d.judgeWaitMs);
    if (!(await sealTask(db, taskId))) {
      s.pending = [];
      return 'think';
    }
    s.answer = withoutInternalMarks(await d.redact(step.text), '', false);
    return 'finish';
  }
  // 화면을 다루지 않는 호출만 같은 입력으로 이어지면 진전이 없다. 읽기·스크롤처럼 같은 입력이 정상인 도구는 세지 않는다.
  const idle = step.calls.every((c) => c.name === END_DECLINED || c.name === REPORT_PROGRESS || c.name === ASK_PERMISSION || c.name === CHOOSE_LOGIN_METHOD || c.name === CONFIRM_ON_DEVICE || isVaultRequestName(c.name));
  const turn = idle ? JSON.stringify(step.calls.map((c) => [c.name, c.input])) : '';
  s.repeated = { turn, times: turn && s.repeated.turn === turn ? s.repeated.times + 1 : 1 };
  if (s.repeated.times > REPEATED_TURNS_MAX) throw new StepLimitError('같은 호출이 진전 없이 이어진다');
  s.pending = step.calls;
  return route(d, s);
}
