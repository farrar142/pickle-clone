/**
 * 사람을 기다리는 단계: 묻기(허락·입력 카드)와 넘기기(직접 조작). 답을 도구 결과로 바꾸는 `applyAnswer` 는 컨테이너를 쥔 채
 * 받는 길과 내렸다 잇는 길이 함께 쓴다.
 */
import { eq } from 'drizzle-orm';
import { BrowserToolError, registrableDomain } from '@pickle/computer';
import { permissionRequests, pickles, tasks, users, type Db } from '@pickle/db';
import { cardContacts, ASK_PERMISSION, CHOOSE_LOGIN_METHOD, CONFIRM_ON_DEVICE, COMPUTER_CLOSED_TEXT, INPUT_ALONE_TEXT, logFailure, permissionTaskLimitText, permissionWaitingLimitText, parsePermissionInput, type PermissionInput, parseRequestCodeInput, parseRequestSecretInput, parseTakeoverInput, PERMISSION_ALONE_TEXT, permissionResultText, strictAutonomy, TAKEOVER_ALONE_TEXT, TAKEOVER_CHANGED_TEXT, TAKEOVER_DISMISSED_TEXT, TAKEOVER_DONE_CLOSING_TEXT, TAKEOVER_DONE_TEXT, TAKEOVER_REFUSED_TEXT, TAKEOVER_TIMEOUT_TEXT, toolResultMessage, TRUNCATED_CALL_TEXT, USER_TAKEOVER_DISMISSED_TEXT, USER_TAKEOVER_DONE_TEXT, type AgentCall } from '@pickle/agent';
import { closeTakeover, createPermissionCardTx, declinesOption, publishStatus } from '@pickle/events';
import type { ToolConfirm } from '@pickle/core/base/feature.js';
import { mcpPinOf } from '@pickle/core/mcp/cards.js';
import { McpStopped } from '@pickle/core/mcp/connectTask.js';
import { consentOf } from '@pickle/core/task/consent.js';
import type { VaultRequestData } from '@pickle/vault';
import { changeInstruction } from '@pickle/core/chat/chatAnswer.js';
import { pendingInterrupt } from '@pickle/core/task/interrupt.js';
import { logToolFailed } from './base.js';
import { answeredCardOf, askChoice, askDevice, askPermission, awaitAnswer, DEFAULT_PERMISSION_LIMITS, openWait, optionLabelOf, requestCount, tooManyWaiting, WAITING_LABEL, type Opened, type WaitInput } from '@pickle/core/task/permission.js';
import { alreadyApprovedText, covered, missingCardText, namesSavedCard, paysFor, payLabels, previousPayment, PREVIOUS_LABEL, purchaseApproval, sameSite } from '@pickle/core/purchase/purchase.js';
import { approveWallet, picksWallet, walletOptionLabel, walletRefused, type WalletResult } from '@pickle/core/purchase/wallet.js';
import { isLoginService } from '@pickle/core/purchase/loginServices.js';
import { askInput, expireCode, inputFormOf, inputResultText, inputTitle, toolOfForm, wrongPassword, codeFilled, accessState, ACCESS_ON_TEXT, ACCESS_UNKNOWN_TEXT, UNATTENDED_TEXT, type InputRequest } from '@pickle/core/purchase/vaultInput.js';
import { cardTitleOps } from '../../base/retitle.js';
import { redactDeep } from '../../base/redact.js';
import { shopOf, withSiteRow } from '../../base/siteRow.js';
import { INTERRUPTED_CALL_TEXT } from '@pickle/core/base/texts.js';
import { transitionTask } from '@pickle/core/task/taskState.js';
import { awaitTakeover, CLOSING_MS, endTakeover, forgetLive, holdingRoom, liveNow, openTakeover, takeoverCap, type LiveDeps, type OpenedTakeover, type TakeoverTarget } from '../../task/takeover.js';
import { viewOf } from '../../task/liveView.js';
import { isUserCall, userRoom } from './userTakeover.js';
import { liveAskKey } from '@pickle/protocol';
import type { ComputerSession } from '../../computer/computer.js';
import type { Pause } from './pause.js';
import { TakeoverLostError } from './base.js';
import { consentAnswered } from './consent.js';
import type { Desk } from './desk.js';
import type { LoginRun } from './login.js';
import { currentHost } from './guard.js';
import { checkStepLimit, handOverOf, type Step } from './route.js';
import type { State, ToolResults } from './state.js';

const ACCESS_REMINDED = 'access-off';
const ACCESS_FIRST_TEXT = '허락 카드를 띄우지 않았다. 카드·연결 접근이 꺼져 있어 저장한 카드를 쓸 수 없다. request_access 를 먼저 부르고, 접근이 켜지면 허락을 묻는다.';

/** 대기를 여는 데 필요한 것. */
export type Prepared = { open: (db: Db, base: WaitInput) => Promise<Opened>; opened: () => Promise<void>; title: string; input: boolean; code?: boolean; choice?: boolean; /** 모델이 부른 도구가 아니다: 답은 사용자 말로 붙인다. */ synthetic?: boolean };

const limitsOf = (d: Desk) => ({ ...DEFAULT_PERMISSION_LIMITS, ...d.deps.permission });

/** 입력 카드의 답: 거절이면 세우고, 값을 주거나 말을 바꿨으면 거둔다. 모름·만료는 그대로 둔다. */
function heardInput(s: State, result: VaultRequestData['result']): void {
  if (result === 'dismissed') s.refusedIdle = true;
  else if (result !== 'forgot' && result !== 'expired') s.refusedIdle = false;
}

/** 연결 작업의 로그인 카드에서 그만뒀거나 카드가 만료됐으면 까닭을 남기고 끝낸다. 입력한 뒤의 로그인은 다시 허락받는다. */
function heardLogin(run: LoginRun, request: typeof permissionRequests.$inferSelect, input: VaultRequestData | null): void {
  const declined = input ? input.result === 'dismissed' || input.result === 'forgot' : request.choice && declinesOption(request.options, request.optionId);
  // 자리를 비켜 주느라 닫힌 카드는 화면을 다시 열어 잇는다.
  const expired = input ? input.result === 'expired' && input.closedBy !== 'yield' : request.answeredBy === 'expired';
  if (declined || expired) run.outcome = { error: new McpStopped(declined ? 'declined' : 'expired') };
  else if (input?.form === 'login' || input?.form === 'code') run.allowed = null;
}

/** `mustAsk`·`limitRefused` 를 거두는 답인가. */
function approves(r: typeof permissionRequests.$inferSelect): boolean {
  // 연결한 앱의 도구 카드는 그 호출 하나의 허락이다.
  if (mcpPinOf(r)) return false;
  if (r.kind === 'vault') {
    const v = r.vault as VaultRequestData;
    return v.result === 'confirmed' && v.purchase !== undefined;
  }
  return r.kind === 'permission' && !r.choice && r.optionId !== null && !declinesOption(r.options, r.optionId) && !walletRefused(r);
}

/** 간편결제를 골랐으면 그 결제의 승인을 받아 요청 행에 적는다. 다시 이어도 적은 답을 쓴다. */
async function askWallet(d: Desk, request: typeof permissionRequests.$inferSelect): Promise<WalletResult | null> {
  if (request.kind !== 'permission' || !picksWallet(request.options, request.optionId)) return null;
  if (request.press?.wallet) return request.press.wallet;
  await d.db.update(tasks).set({ heartbeatAt: d.now() }).where(eq(tasks.id, d.taskId));
  const lines = (request.rows as Array<{ label: string; value: string }>).map((r) => `${r.label} ${r.value}`);
  const result = d.deps.wallet ? await approveWallet(d.deps.wallet, d.userId, { requestId: request.id, title: request.title, lines }, d.deps.walletTimeoutMs) : 'declined';
  await d.db.update(permissionRequests).set({ press: { ...(request.press ?? { site: null, presses: [] }), wallet: result } }).where(eq(permissionRequests.id, request.id));
  return result;
}

const walletText = (result: WalletResult, name: string): string =>
  result === 'approved'
    ? `\n간편결제를 골랐고 「${name}」 승인을 받았다. 결제 화면에서 그 결제 수단을 골라 결제한다. 저장한 카드는 넣지 않는다.`
    : `\n「${name}」 승인을 받지 못했다(${result === 'timeout' ? '시간 초과' : '거절'}). 결제하지 않는다. 다시 묻지 말고 누르지 않은 채 end_declined 로 그만둔다.`;

/** 답 [requestId] 를 반영해 `mustAsk` 를 고치고, 바꾸는 답이면 모델에 덧붙일 글을 낸다. */
export async function afterAnswer(d: Desk, s: State, requestId: string): Promise<string> {
  const [r] = await d.db.select().from(permissionRequests).where(eq(permissionRequests.id, requestId));
  if (r?.answeredBy === 'chat' && !r.optionId) {
    s.mustAsk = true;
    s.limitRefused = false;
  } else if (r && approves(r)) s.mustAsk = s.limitRefused = false;
  const instruction = await changeInstruction(d.db, d.userId, requestId);
  return instruction ? `\n바꾼 뒤에 할 일: 「${instruction}」` : '';
}

/**
 * 허락·입력 카드의 답을 상태에 반영하고, 그 호출에 줄 결과를 낸다.
 * `resumed`: 컨테이너를 내렸다 잇는 길이라 입력 결과 글에 그 사실이 들어간다.
 */
export async function applyAnswer(d: Desk, s: State, request: typeof permissionRequests.$inferSelect, o: { resumed: boolean }): Promise<{ name: string; text: string }> {
  const { db, userId, taskId } = d;
  // 어느 선택지와도 뜻이 같지 않은 채팅 말이면 도구 한도와 허락 한도를 새로 센다.
  s.freeAnswer = request.answeredBy === 'chat' && !request.optionId;
  if (s.freeAnswer) {
    s.stepBase = s.seq;
    s.modelCalls = 0;
    s.askBase = await requestCount(db, taskId, 'permission');
  }
  // 사람이 답했으면 진전이 있다.
  s.repeated = { turn: '', times: 0 };
  const consent = consentOf(request);
  if (consent) return consentAnswered(d, request, consent, o);
  const input = request.kind === 'vault' ? (request.vault as VaultRequestData) : null;
  if (input) heardInput(s, input.result);
  if (d.login) heardLogin(d.login, request, input);
  // 간편결제는 승인까지 받아야 허락이다.
  const wallet = await askWallet(d, request);
  if (wallet && wallet !== 'approved') s.refusedIdle = true;
  // 확인 카드로 받은 구매 승인은 허락이다.
  if (input ? input.result === 'confirmed' && input.purchase : request.kind === 'permission' && !request.choice && (!wallet || wallet === 'approved')) s.permitted = true;
  // 고르기 카드의 「그만두기」는 모델이 end_declined 를 부르지 않아도 그만둔 것이다.
  if (request.choice && declinesOption(request.options, request.optionId)) s.refusedIdle = true;
  const changedTo = await afterAnswer(d, s, request.id);
  if (input) return { name: toolOfForm(input.form), text: `${await inputResultText(db, userId, request.id, o.resumed ? { resumed: true } : {})}${changedTo}` };
  const answer = permissionResultText(request.answeredBy, request.answerText ?? '', optionLabelOf(request), answeredCardOf(request));
  if (request.choice && (request.options as Array<{ device?: boolean }>)[0]?.device) return { name: CONFIRM_ON_DEVICE, text: `${answer}\n휴대폰에서 승인했는지는 browser_read 로 다시 읽어 확인한다.${changedTo}` };
  if (request.choice) return { name: CHOOSE_LOGIN_METHOD, text: `${answer}\n로그인 방법을 고른 것이며 어떤 동작의 허락도 아니다.${changedTo}` };
  return { name: ASK_PERMISSION, text: `${answer}${wallet ? walletText(wallet, d.deps.wallet?.name ?? '간편결제') : ''}${changedTo}` };
}

export function inputWait(d: Desk, request: InputRequest): Prepared {
  return {
    open: (db, base) => askInput({ db, redis: d.redis }, limitsOf(d), { ...base, request }),
    opened: async () => d.session?.vault?.blockScreenshot(),
    title: inputTitle(request),
    input: true,
    code: request.form === 'code',
  };
}

const CANNOT_CONTACT_TEXT = '이 작업은 전화를 걸거나 문자를 보낼 수 없어 카드를 띄우지 않았다. 할 수 없다고 말하고, 대신 할 수 있는 일만 한다.';

async function prepareChoice(d: Desk, call: AgentCall): Promise<{ error: string; reason: string } | Prepared> {
  const raw = (call.input as { methods?: unknown } | null)?.methods;
  const methods = Array.isArray(raw) ? [...new Set(raw.map((m) => (typeof m === 'string' ? m.trim() : '')))] : [];
  if (methods.length < 1 || methods.length > 2 || methods.some((m) => !m || m.length > 24 || m === '그만두기')) {
    return { error: 'methods 는 화면의 로그인 버튼 이름 1~2개(각 24자 이하)다. 「그만두기」는 넣지 않는다.', reason: 'bad_input' };
  }
  if (!d.session?.vault) return { error: '지금은 비밀 보관을 쓸 수 없다. 입력을 요구하는 화면에서 멈추고 사용자에게 알린다.', reason: 'no_vault' };
  try {
    const { host } = await d.session.vault.currentSite();
    const names = await Promise.all(methods.map((m) => d.redact(m)));
    const rest = (call.input as { others?: unknown }).others;
    const others = await Promise.all((Array.isArray(rest) ? rest : []).filter((m): m is string => typeof m === 'string').map((m) => m.trim().slice(0, 24)).filter((m) => m !== '' && m !== '그만두기').slice(0, 6).map((m) => d.redact(m)));
    return {
      open: (db, base) => askChoice({ db, redis: d.redis }, limitsOf(d), { ...base, host, methods: names, others }),
      opened: async () => {},
      title: `${host} 로그인 방법`,
      input: true,
      choice: true,
    };
  } catch (e) {
    if (e instanceof BrowserToolError) return { error: e.message, reason: 'screen_unusable' };
    throw e;
  }
}

/** 다른 기기 승인 확인 카드. 화면의 숫자만 짧게 싣는다. */
async function prepareDevice(d: Desk, call: AgentCall): Promise<Prepared> {
  const raw = (call.input as { number?: unknown } | null)?.number;
  const number = typeof raw === 'string' && /^[0-9A-Za-z ]{1,8}$/.test(raw.trim()) ? raw.trim() : undefined;
  const host = (await d.session?.vault?.currentSite().then((site) => site.host, () => undefined)) ?? new URL(d.login!.task.url).hostname;
  return {
    open: (db, base) => askDevice({ db, redis: d.redis }, limitsOf(d), { ...base, host, ...(number ? { number } : {}) }),
    opened: async () => {},
    title: `${host} 휴대폰 승인`,
    input: true,
    choice: true,
  };
}

/** 대기를 여는 호출 하나를 준비한다. 열 수 없으면 모델에 돌려줄 오류 글. */
async function prepareWait(d: Desk, s: State, call: AgentCall): Promise<{ error: string; reason: string } | Prepared> {
  const { db, redis, userId, taskId, task, peer, vault, runId } = d;
  if (d.computerGone) return { error: COMPUTER_CLOSED_TEXT, reason: 'computer_closed' };
  if (call.name === CHOOSE_LOGIN_METHOD) return prepareChoice(d, call);
  if (d.login && call.name === CONFIRM_ON_DEVICE) return prepareDevice(d, call);
  const form = inputFormOf(call.name);
  if (form) {
    if (d.unattended && (form === 'login' || form === 'code')) return { error: UNATTENDED_TEXT, reason: 'unattended' };
    // 켜져 있는지는 모델의 말이 아니라 노드에 묻는다.
    if (form === 'access') {
      const state = await accessState(db, vault!, userId, d.now());
      if (state !== 'off') return { error: state === 'on' ? ACCESS_ON_TEXT : ACCESS_UNKNOWN_TEXT, reason: state === 'on' ? 'access_on' : 'access_unknown' };
    }
    if (form === 'access' || form === 'card') return inputWait(d, { form, site: null });
    let secret: { label: string; once: boolean } | undefined;
    let anywhere = false;
    if (form === 'secret') {
      const parsed = parseRequestSecretInput(call.input);
      if (!parsed.ok) return { error: parsed.error, reason: 'bad_input' };
      secret = { label: await d.redact(parsed.value.label), once: parsed.value.once };
      ({ anywhere } = parsed.value);
    }
    if (anywhere) return inputWait(d, { form, site: null, ...secret });
    if (!d.session?.vault) return { error: '지금은 비밀 보관을 쓸 수 없다. 입력을 요구하는 화면에서 멈추고 사용자에게 알린다.', reason: 'no_vault' };
    try {
      const { host: site, topHost } = await d.session.vault.currentSite();
      let again: Pick<InputRequest, 'reason' | 'username' | 'channel'> = {};
      if (form === 'login') again = (await wrongPassword(db, userId, taskId, site)) ?? {};
      if (form === 'code') {
        const { channel, wrong } = parseRequestCodeInput(call.input);
        again = { ...(channel ? { channel } : {}), ...(wrong && (await codeFilled(db, taskId, site)) ? { reason: 'wrong_code' as const } : {}) };
      }
      const signIn = form === 'login' || form === 'code';
      const icon = signIn && isLoginService(site, topHost) ? await d.session.vault.favicon(site) : null;
      const other = d.login && form === 'login' && registrableDomain(site) !== registrableDomain(new URL(d.login.task.url).hostname);
      return inputWait(d, { form, site, ...secret, ...again, ...(signIn ? { topHost } : {}), ...(icon ? { icon } : {}), ...(other ? { forServer: d.login!.task.name } : {}) });
    } catch (e) {
      // 비밀 값은 열어 둔 화면이 없어도 받는다. 인증번호·로그인은 그 화면의 것이다.
      if (e instanceof BrowserToolError && form === 'secret') return inputWait(d, { form, site: null, ...secret });
      if (e instanceof BrowserToolError) return { error: e.message, reason: 'screen_unusable' };
      throw e;
    }
  }
  const parsed = parsePermissionInput(call.input);
  if (!parsed.ok) return { error: parsed.error, reason: 'bad_input' };
  // 작업은 전화를 걸지도 문자를 보내지도 못한다. 내 PC 작업은 PC 의 앱으로 보낼 수 있어 둔다.
  if (!d.pcMode && cardContacts(parsed.value)) return { error: CANNOT_CONTACT_TEXT, reason: 'cannot_contact' };
  const asked = [parsed.value.title, ...parsed.value.rows.map((r) => `${r.label} ${r.value}`)];
  if (vault) {
    const gone = await missingCardText(db, userId, asked);
    if (gone) return { error: gone, reason: 'card_missing' };
  }
  // 꺼진 접근은 허락보다 먼저 묻는다: 허락과 카드 확인까지 답한 뒤에야 접근 카드가 떴다(#298). 한 번만 알린다.
  if (vault && !s.reminded.has(ACCESS_REMINDED) && paysFor(payLabels(parsed.value)) && namesSavedCard(asked) && (await accessState(db, vault, userId, d.now())) === 'off') {
    s.reminded.add(ACCESS_REMINDED);
    return { error: ACCESS_FIRST_TEXT, reason: 'access_first' };
  }
  const approval = peer ? null : await purchaseApproval(db, taskId, s.changedAt);
  if (approval && !approval.press?.presses.some((x) => !x.step) && !s.reminded.has(approval.id) && paysFor(payLabels(parsed.value)) && covered(approval, asked) && sameSite(approval.press?.site, shopOf(s.pageUrl))) {
    s.reminded.add(approval.id);
    return { error: alreadyApprovedText(approval), reason: 'already_approved' };
  }
  const before = !peer && paysFor(payLabels(parsed.value)) ? await previousPayment(db, taskId, asked, parsed.previous) : null;
  if (before && 'error' in before) return { ...before, reason: 'previous_payment' };
  const rows = parsed.value.rows.filter((r) => r.label !== PREVIOUS_LABEL);
  const value = await redactDeep({ ...parsed.value, rows: before ? [before.row, ...rows] : rows }, d.redact);
  const sited = await withSiteRow(db, { userId, messageId: task.messageId, pageUrl: s.pageUrl, input: value });
  // 누구의 부탁인지는 서버가 첫 줄에 적는다. 모델이 바꾸지 못한다.
  const input = peer ? { ...sited, rows: [{ label: '부탁', value: task.title ?? '부탁' }, ...sited.rows.filter((r) => r.label.trim() !== '부탁')] } : sited;
  if (peer) s.askedHosts[call.id] = await currentHost(d, s);
  const offered = !peer && paysFor(payLabels(value)) ? await withWallet(d, input) : input;
  return {
    open: async (conn, base) => {
      // 통화에서 시작한 작업은 카드에도 실제로 쓴 수준을 남긴다.
      const strict = task.fromCallId !== null || task.fromSuggestion;
      const [p] = strict ? await db.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, userId)) : [];
      // 간편결제를 연결한 사용자의 결제 카드에는 그것으로 결제하는 선택지를 더한다.
      const card = await askPermission({ db: conn, redis }, limitsOf(d), { ...base, input: offered, asksBefore: s.askBase, ...(peer ? { autonomy: 'ask_always' } : strict ? { autonomy: strictAutonomy(p?.autonomy) } : {}) });
      // 결제 승인은 카드를 띄운 때의 사이트에 묶인다.
      const site = shopOf(s.pageUrl);
      if (!('error' in card) && !peer && site && paysFor(payLabels(value))) await conn.update(permissionRequests).set({ press: { site, presses: [] } }).where(eq(permissionRequests.id, card.requestId));
      return card;
    },
    opened: async () => {
      if (peer || runId) return;
      const titled = await d.whileOpen(await cardTitleOps({ db }, task, value));
      if (titled.length > 0) await d.patch(titled);
    },
    title: peer ? (task.title ?? '부탁') : value.title,
    input: false,
  };
}

/** 연결한 간편결제가 있으면 선택지를 하나 더한다. 물을 수 없으면 더하지 않는다. */
async function withWallet(d: Desk, input: PermissionInput): Promise<PermissionInput> {
  const { wallet } = d.deps;
  if (!wallet || !(await wallet.status(d.userId).catch(() => ({ connected: false }))).connected) return input;
  const [u] = await d.db.select({ locale: users.locale }).from(users).where(eq(users.id, d.userId)).limit(1);
  const label = walletOptionLabel(wallet.name, u?.locale);
  // 모델이 같은 이름을 적었으면 그것이 간편결제다. 승인 없이 지나가지 않게 한다.
  if (input.options.some((o) => o.label === label)) return { ...input, options: input.options.map((o) => (o.label === label ? { label, wallet: true as const } : o)) };
  return { ...input, options: [...input.options, { label, wallet: true }] };
}

/**
 * 허락·입력 카드를 띄우고 답을 `call` 의 결과로 이력에 붙인다(`others` 는 같은 응답의 다른 호출 결과). 이은 뒤 `then` 으로 간다.
 * 컨테이너를 쥐지 못하거나 내렸으면 job 을 끝낸다: 작업은 대기에 남고 답이 오면 재개 job 이 잇는다.
 */
export function cardPause(d: Desk, s: State, call: AgentCall, prepared: Prepared, others: ToolResults, then: () => Step | Promise<Step>, heldAnswer?: (request: typeof permissionRequests.$inferSelect, text: string) => Step): Pause {
  const { db, redis, userId, taskId, task, deps, now } = d;
  const answered = (ok: boolean, text: string) => s.messages.push(prepared.synthetic ? { role: 'user', content: text } : toolResultMessage([...others, { call, ok, text }]));
  return {
    kind: 'card',
    callId: call.id,
    others,
    refused: async (error, limit) => {
      s.limitRefused ||= limit;
      answered(false, error);
      return then();
    },
    open: async (io) => {
      const limits = limitsOf(d);
      const askedAt = now();
      const asked = await prepared.open(io.db, {
        userId,
        taskId,
        taskCardId: d.card.id,
        callId: call.id,
        seq: s.seq,
        keep: io.keep,
        now: askedAt,
        noContainer: !d.session,
      });
      if ('error' in asked) {
        logToolFailed(taskId, call.name, asked.reason);
        return { refused: asked.error, limit: asked.limit };
      }
      return {
        requestId: asked.requestId,
        hold: async () => {
          await prepared.opened();
          await d.follow();
          await publishStatus(redis, userId, null);
          // 기다림을 늦추지 않게 발송은 따로 둔다.
          void d.push.sendPermissionRequest({ userId, requestId: asked.requestId, taskId, cardId: asked.cardId, title: prepared.title, ...(prepared.input ? { input: true } : {}), ...(prepared.choice ? { choice: true } : {}), ...(prepared.code ? { ttlMs: asked.holdUntil.getTime() - now().getTime() } : {}) }).catch(() => {});
          // 컨테이너를 쥐지 않는 대기: job 을 끝내고 답이 오면 재개 job 이 잇는다.
          if (!asked.held) return null;
          deps.onHeld?.();
          let closedBy: 'yield' | 'timeout' | undefined;
          const session = d.session!;
          const resumed = await awaitAnswer(
            { db, redis },
            { userId, taskId, requestId: asked.requestId, startedAt: s.startedAt, askedAt, holdUntil: asked.holdUntil, pollMs: limits.pollMs, now, stop: deps.stop, alive: session.alive?.bind(session), onRelease: (why) => (closedBy = why) },
          );
          // 이어 갈 수 없다: 작업은 허락 대기에 남고 컴퓨터만 내린다. 인증번호 카드는 화면과 함께 만료된다.
          if (!resumed) {
            if (prepared.code && (await expireCode({ db, redis }, { userId, taskId, requestId: asked.requestId, now: now(), ...(closedBy ? { closedBy } : {}) }))) {
              await deps.resumeQueue?.enqueueResume?.(taskId, userId, asked.requestId).catch((e) => logFailure('resume_enqueue_failed', { userId, taskId }, e));
            }
            return null;
          }
          return async () => {
            s.startedAt = resumed.startedAt;
            s.declined = s.gaveUp = false;
            const [request] = await db.select().from(permissionRequests).where(eq(permissionRequests.id, asked.requestId));
            const result = await applyAnswer(d, s, request!, { resumed: false });
            await d.patch([
              ...(await d.whileOpen(await d.retitle())),
              { op: 'replace', path: '/status', value: 'running' },
              { op: 'replace', path: '/startedAt', value: s.startedAt.toISOString() },
            ]);
            await d.follow();
            await publishStatus(redis, userId, task.title ?? null);
            if (heldAnswer) return heldAnswer(request!, result.text);
            answered(true, result.text);
            return then();
          };
        },
      };
    },
  };
}

/** 묻기 단계: 허락·입력 호출은 혼자여야 연다. */
export async function ask(d: Desk, s: State): Promise<Step> {
  checkStepLimit(d, s);
  const refuse = (text: string, reason: string) => {
    for (const c of s.pending) logToolFailed(d.taskId, c.name, reason);
    s.messages.push(toolResultMessage(s.pending.map((c) => ({ call: c, ok: false, text }))));
  };
  const call = s.pending[0]!;
  s.seq += s.pending.length;
  if (await d.heard()) refuse(INTERRUPTED_CALL_TEXT, 'interrupted');
  else if (s.truncated) refuse(TRUNCATED_CALL_TEXT, 'truncated');
  else if (s.pending.length > 1) refuse(s.pending.every((c) => c.name === ASK_PERMISSION) ? PERMISSION_ALONE_TEXT : INPUT_ALONE_TEXT, 'not_alone');
  else {
    const prepared = await prepareWait(d, s, call);
    if ('error' in prepared) refuse(prepared.error, prepared.reason);
    else return d.suspend(cardPause(d, s, call, prepared, [], () => 'think'));
  }
  return 'think';
}

/** 넘기기 단계: 직접 조작 호출이 있으면 같은 응답의 다른 호출은 실행하지 않는다. */
export async function takeover(d: Desk, s: State): Promise<Step> {
  const handOver = handOverOf(d, s.pending)!;
  if (isUserCall(handOver)) {
    s.seq += 1;
    // 그만두거나 바꾸라는 말이 먼저다. 뜻은 남아 다음 자리에서 다시 본다.
    return (await d.heard()) ? 'think' : takeOver(d, s, d.deps.live!, handOver, []);
  }
  checkStepLimit(d, s);
  s.seq += s.pending.length;
  const others: ToolResults = s.pending.filter((c) => c !== handOver).map((call) => ({ call, ok: false, text: TAKEOVER_ALONE_TEXT }));
  for (const o of others) logToolFailed(d.taskId, o.call.name, 'not_alone');
  const refuse = (text: string, reason: string) => {
    logToolFailed(d.taskId, handOver.name, reason);
    s.messages.push(toolResultMessage([...others, { call: handOver, ok: false, text }]));
  };
  if (await d.heard()) refuse(INTERRUPTED_CALL_TEXT, 'interrupted');
  else if (s.truncated) refuse(TRUNCATED_CALL_TEXT, 'truncated');
  else return takeOver(d, s, d.deps.live!, handOver, others);
  return 'think';
}

/** 화면을 사용자에게 넘기고 답을 `call` 의 결과로 이력에 붙인다(`others` 는 같은 응답의 다른 호출 결과). */
async function takeOver(d: Desk, s: State, base: LiveDeps, call: AgentCall, others: ToolResults): Promise<Step> {
  const { redis, userId, taskId, task, peer, now } = d;
  const limits = limitsOf(d);
  const byUser = isUserCall(call);
  // 사용자가 시작한 것에는 도구 호출이 없다.
  const answered = (ok: boolean, text: string): Step => (s.messages.push(byUser ? { role: 'user', content: text } : toolResultMessage([...others, { call, ok, text }])), 'think');
  /** 넘기지 못했다. 사용자가 시작한 것은 뜻을 남기고 다음 자리에서 다시 한다. */
  const refused = (text: string): Step => {
    if (!byUser) return answered(false, text);
    d.askRefused = true;
    return 'think';
  };
  const parsed = byUser ? ({ ok: true, value: { reason: '' } } as const) : parseTakeoverInput(call.input);
  const no = (text: string, reason: string) => {
    logToolFailed(taskId, call.name, reason);
    return refused(text);
  };
  if (!parsed.ok) return no(parsed.error, 'bad_input');
  if (d.computerGone) return no(COMPUTER_CLOSED_TEXT, 'computer_closed');
  const current = d.session;
  const target = current?.takeover;
  if (!current || !target || (current.alive && !(await current.alive()))) return no(TAKEOVER_REFUSED_TEXT, 'no_computer');
  const live = await liveNow(d.db, base);
  // 못 넘기는 때에는 화면을 건드리지 않는다(카드 칸·영상·화면 사진).
  if (!takeoverCap(live, target, now()) || !target.screen.frontHost() || !(await holdingRoom(d.db, limits, now()))) return no(TAKEOVER_REFUSED_TEXT, 'takeover_not_opened');
  // 조작 뒤의 화면은 사진으로 보내지 않는다. 표시는 대기에 앞서 이어 갈 이력에 남긴다.
  current.vault?.blockScreenshot();
  const reason = byUser ? '' : await d.redact(parsed.value.reason);
  return d.suspend({
    kind: 'takeover',
    callId: call.id,
    others,
    refused: async (error) => {
      const next = refused(error);
      // 여는 사이에 자리를 뺏긴 것은 기다리면 풀린다: 마무리도 다시 미룬다.
      if (byUser && (await userRoom(d)) === 'busy') d.askRefused = false;
      return next;
    },
    open: async (io) => {
      const askedAt = now();
      const view = viewOf(current);
      await view?.stop();
      const asked = await openTakeover({ db: io.db, redis }, live, limits, { userId, taskId, taskCardId: d.card.id, callId: call.id, reason, target, byUser, seq: s.seq, keep: io.keep, now: askedAt });
      if (!asked) {
        logToolFailed(taskId, call.name, 'takeover_not_opened');
        await view?.start();
        return { refused: TAKEOVER_REFUSED_TEXT };
      }
      // 사용자의 뜻은 요청이 열리면 다한 것이다. 모델이 연 것도 같다.
      await redis.del(liveAskKey(taskId));
      d.askRefused = false;
      return {
        requestId: asked.requestId,
        hold: async () => {
          await d.follow();
          await publishStatus(redis, userId, null);
          // 기다림을 늦추지 않게 발송은 따로 둔다.
          void d.push.sendPermissionRequest({ ...asked.push, ...(peer ? { title: `${task.title} · ${asked.push.title}` } : {}), ttlMs: Math.min(live.holdSeconds * 1000, asked.capAt.getTime() - askedAt.getTime()) }).catch(() => {});
          const next = await handedOver(d, s, live, { asked, askedAt, target, current, byUser, answered });
          return async () => next;
        },
      };
    },
  });
}

/** 넘긴 화면을 기다리고 끝을 처리한다. `end` 면 job 을 끝낸다: 채팅의 그만두라는 말이 작업을 닫았다. */
async function handedOver(d: Desk, s: State, live: LiveDeps, o: { asked: OpenedTakeover; askedAt: Date; target: TakeoverTarget; current: ComputerSession; byUser: boolean; answered: (ok: boolean, text: string) => Step }): Promise<Step> {
  const { db, redis, userId, taskId, task, deps, now } = d;
  const { asked, askedAt, target, current, byUser, answered } = o;
  const limits = limitsOf(d);
  deps.onHeld?.();
  const { requestId, run, capAt } = asked;
  const ended = await awaitTakeover({ db, redis }, live, { taskId, requestId, capAt, target, pollMs: limits.pollMs, now, stop: deps.stop, alive: current.alive?.bind(current) });
  // 넘겨받았으면 사이트에서 무언가 나갔을 수 있다.
  if (ended.opened) {
    s.everTouched = s.touchedAfterAnswer = s.acted = true;
    s.refusedIdle = false;
  }
  const result = ended.result;
  /** 컨테이너를 남기는 끝은 영상을 끄고 가린 뒤에 잇는다. */
  // 사용자가 시작해 놓고 아무도 넘겨받지 않았으면 화면은 그대로라 컨테이너를 남긴다.
  const unclaimed = byUser && result === 'timeout' && !ended.opened;
  const timedOut = result === 'timeout' && !unclaimed;
  const keeps = unclaimed || result === 'done' || result === 'dismissed' || (result === 'cancelled' && (await pendingInterrupt(db, taskId)) === 'change');
  const dead = result === 'done' && current.alive && !(await current.alive());
  let failed = false;
  if (keeps) {
    const stopped = await endTakeover(live, { taskId, requestId, target, run }, redis);
    failed = dead || !stopped;
  } else {
    await live.stream.stop(target.endpoint).catch(() => {});
    await live.host.detachLive(taskId).catch(() => {});
    await forgetLive(redis, requestId);
  }
  if (result === 'lost') {
    await closeTakeover(db, redis, { requestId, result: 'lost' });
    await d.dropComputer();
    throw new TakeoverLostError('직접 조작을 기다리던 화면이 닫혔다');
  }
  if (result === 'cancelled' && !keeps) return 'end';
  const closing = result === 'done' && capAt.getTime() - now().getTime() < CLOSING_MS;
  if (failed || closing || timedOut) await d.dropComputer();
  else await viewOf(current)?.start();
  // 기다린 시간은 경과 시간에서 뺀다.
  s.startedAt = new Date(s.startedAt.getTime() + (now().getTime() - askedAt.getTime()));
  if (!(await transitionTask(db, taskId, 'running', { startedAt: s.startedAt }))) return 'end';
  await d.patch([
    { op: 'replace', path: '/status', value: 'running' },
    { op: 'replace', path: '/startedAt', value: s.startedAt.toISOString() },
  ]);
  await d.follow();
  await publishStatus(redis, userId, task.title ?? null);
  // 컨테이너가 없으면 시간 넘김처럼 마무리한다.
  if (timedOut || failed) {
    s.takeoverMissed = true;
    s.lastToolOk = true;
    return answered(false, TAKEOVER_TIMEOUT_TEXT);
  }
  if (closing) {
    s.lastToolOk = true;
    return answered(true, TAKEOVER_DONE_CLOSING_TEXT);
  }
  if (byUser && result === 'done') return answered(true, USER_TAKEOVER_DONE_TEXT);
  // 스스로 시작한 것을 그만둔 것은 일을 거절한 것이 아니다.
  if (byUser && (result === 'dismissed' || unclaimed)) return answered(true, USER_TAKEOVER_DISMISSED_TEXT);
  if (result === 'dismissed') {
    // 사용자가 그만둔 것이다. 그 뒤 아무것도 하지 않고 끝나면 「그만뒀어요」다.
    s.refusedIdle = true;
    return answered(false, TAKEOVER_DISMISSED_TEXT);
  }
  return answered(result === 'done', result === 'done' ? TAKEOVER_DONE_TEXT : TAKEOVER_CHANGED_TEXT);
}

/** 연결한 앱의 도구 카드(명세 18 §9). 호출을 내려놓고 job 을 끝낸다: 답이 오면 재개 job 이 고정한 인자로 다시 부른다. */
export function toolCardPause(d: Desk, s: State, held: { call: AgentCall; seq: number; rest: AgentCall[] }, card: ToolConfirm, others: ToolResults, then: () => Step | Promise<Step>, keepComputer = false): Pause {
  const { redis, userId, taskId } = d;
  const stored = [{ id: 'o1', label: '실행하기', mcp: card.pin }, { id: 'o2', label: '그만두기', declines: true }];
  const prepared: Prepared = {
    async open(tx, base) {
      const limits = limitsOf(d);
      if ((await requestCount(tx, taskId, 'permission')) - s.askBase >= limits.maxAsksPerTask) return { error: permissionTaskLimitText(limits.maxAsksPerTask), reason: 'task_limit', limit: true };
      if (await tooManyWaiting(tx, userId, limits.maxWaiting)) return { error: permissionWaitingLimitText(limits.maxWaiting), reason: 'waiting_limit', limit: true };
      const { emoji, title, rows } = card;
      // 브라우저에서 하던 것을 이어야 하는 카드는 자리가 있으면 컴퓨터를 쥐고 기다린다.
      return openWait({ db: tx, redis }, limits, { ...base, ...(keepComputer ? {} : { noContainer: true }) }, {
        request: { emoji, title, rows, options: stored },
        createCard: (t, requestId) =>
          createPermissionCardTx(t, { userId, taskId, requestId, state: { requestId, emoji, title, rows, options: stored.map(({ id, label }) => ({ id, label })), status: 'open', answerText: null, answeredBy: null } }),
        step: { tool: ASK_PERMISSION, label: `허락을 여쭤봤어요: ${title}`, input: { tool: held.call.name, args: held.call.input } },
        waitingLabel: WAITING_LABEL,
      });
    },
    opened: async () => {},
    title: card.title,
    input: false,
  };
  // 카드 줄은 따로 센다: 내려놓은 호출은 제 순번으로 다시 한다.
  s.seq += 1;
  // 쥔 채 기다린 컴퓨터에서는 답을 도구 결과로 붙이지 않고, 내려놓은 호출을 허락·거절을 알고 다시 한다.
  const pause = cardPause(d, s, held.call, prepared, others, then, (request, text) => {
    const approved = request.optionId !== null && !declinesOption(request.options, request.optionId);
    s.pcResume = { callId: held.call.id, seq: held.seq, ...(approved ? { approved: { ...card.pin, requestId: request.id } } : { refused: text }) };
    s.pending = [held.call, ...held.rest];
    s.carried = others;
    return 'tool';
  });
  return {
    ...pause,
    pc: held,
    refused: async (error, limit) => {
      s.limitRefused ||= limit;
      s.messages.push(toolResultMessage([...others, ...[held.call, ...held.rest].map((call) => ({ call, ok: false, text: error }))]));
      return then();
    },
  };
}
