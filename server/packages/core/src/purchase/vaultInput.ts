/** 입력 대기(셋째 조각 명세 §8): 입력 카드를 띄우고, 답을 원래 도구의 결과 글로 옮긴다. */
import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { REQUEST_ACCESS, REQUEST_CARD, REQUEST_CODE, REQUEST_LOGIN, REQUEST_SECRET, SYSTEM_BODY_FLAG, VAULT_FILL, type VaultSecret } from '@pickle/agent';
import { permissionRequests, taskSteps, tasks, vaultCardSites, vaultItems, vaultKeys, vaultOneTime, type Db } from '@pickle/db';
import { announcePermissionAnswer, applyVaultAnswerTx, createVaultCardTx, postMessageTx } from '@pickle/events';
import { sameServiceSites, siteCover, VAULT_LIMITS, VaultError, type SecretVault, type VaultAskReason, type VaultCardState, type VaultForm, type VaultRequestData } from '@pickle/vault';
import { approvalText, purchaseApproval } from './purchase.js';
import { oneLine } from '../task/consent.js';
import { openWait, requestCount, tooManyWaiting, type Opened, type PermissionLimits, type WaitInput } from '../task/permission.js';

export const INPUT_WAITING_LABEL = '입력을 기다리는 중';
const STOP_OPTION = { id: 'stop', label: '그만두기', declines: true };

const NOT_DONE = '이 동작은 하지 않고 지금까지의 결과로 마무리한 뒤 사용자에게 알린다.';
export const inputTaskLimitText = (max: number): string => `입력 요청은 한 작업에 ${max}번까지다. ${NOT_DONE}`;
export const inputWaitingLimitText = (max: number): string => `답을 기다리는 일이 이미 ${max}개다. ${NOT_DONE} 먼저 대기 중인 카드에 답해 달라고 전한다.`;

export const CARD_REJECTED_TEXT = '사용자가 넣지 않겠다고 했다. 다른 길로 넣지 말고 결제를 멈추고 사용자에게 말한다.';
export const SITE_REJECTED_TEXT = '사용자가 이 사이트에는 넣지 않겠다고 했다. 다른 길로 넣지 말고 사용자에게 말한다.';
export const CODE_EXPIRED_TEXT = '인증 화면이 사라졌다 — 인증번호 카드가 만료됐다. 필요하면 인증번호를 묻는 화면까지 다시 가서 request_code 를 부른다.';
export const CODE_YIELDED_TEXT = '인증 화면이 사라졌다 — 사용자의 다른 일을 먼저 하느라 인증번호 카드를 닫았다. 사용자가 거절한 것이 아니다. 인증번호를 묻는 화면까지 다시 가서 request_code 를 부른다.';
export const CODE_TIMED_OUT_TEXT = '인증 화면이 사라졌다 — 사용자가 답하지 않아 인증번호 카드가 만료됐다. 답할 사람이 없으니 다시 로그인하지 말고 request_code 도 부르지 않는다. 지금까지의 결과로 마무리하고, 다시 부탁하면 이어 간다고 전한다.';
/** 답이 없어 닫힌 뒤에 비밀번호를 넣거나 로그인·인증번호를 다시 물으려 할 때. */
export const UNATTENDED_TEXT = '사용자가 인증번호 카드에 답하지 않았다. 비밀번호를 다시 넣거나 다시 묻지 않는다. 지금까지의 결과로 마무리하고, 다시 부탁하면 이어 간다고 전한다.';
export const CODE_YIELDED_DONE_TEXT = '다른 일을 먼저 하느라 닫았어요. 이어서 다시 여쭤볼게요';

const FORM_TOOL: Record<VaultForm, string> = { login: REQUEST_LOGIN, access: REQUEST_ACCESS, card: REQUEST_CARD, secret: REQUEST_SECRET, code: REQUEST_CODE, card_site: VAULT_FILL, item_site: VAULT_FILL };

/** 도구 이름 → 카드 종류. `vault_fill` 의 확인 카드는 도구가 정한다. */
/** 모델이 도구로 부르는 양식이 아니라 `vault_fill` 이 띄우는 확인 카드. */
type ConfirmForm = 'card_site' | 'item_site';
export const inputFormOf = (tool: string): Exclude<VaultForm, ConfirmForm> | null =>
  (Object.keys(FORM_TOOL) as VaultForm[]).find((f): f is Exclude<VaultForm, ConfirmForm> => FORM_TOOL[f] === tool && tool !== VAULT_FILL) ?? null;

/** 재개 때 도구 결과를 붙일 원래 호출의 이름. */
export const toolOfForm = (form: VaultForm): string => FORM_TOOL[form];

/** 카드에 실을 것. `result` 는 답이 정한다. */
export interface InputRequest {
  form: VaultForm;
  site: string | null;
  label?: string | null;
  once?: boolean;
  itemId?: string;
  recordId?: string;
  chain?: string[];
  cardLast4?: string;
  purchase?: VaultRequestData['purchase'];
  reason?: VaultAskReason;
  username?: string;
  channel?: VaultCardState['channel'];
  /** 입력 틀이 든 맨 위 문서의 호스트. `site` 와 다를 때만 카드에 싣는다. */
  topHost?: string;
  /** 목록 서비스의 파비콘(`VaultCardState.icon`). */
  icon?: string;
  forServer?: string;
}

export function inputTitle(a: Pick<InputRequest, 'form' | 'site' | 'label'>): string {
  switch (a.form) {
    case 'login':
      return `${a.site} 로그인`;
    case 'code':
      return `${a.site} 인증번호`;
    case 'card':
      return '결제 수단';
    case 'secret':
      return a.label ?? '비밀 정보';
    case 'access':
      return '접근이 꺼져 있어요';
    case 'card_site':
      return '처음 넣는 곳이에요';
    case 'item_site':
      return '처음 넣는 곳이에요';
  }
}

const stepLabelOf = (a: InputRequest): string =>
  ({
    login: '로그인 정보를 여쭤봤어요',
    access: '접근을 켜 달라고 여쭤봤어요',
    card: '결제 수단을 여쭤봤어요',
    secret: '비밀 정보를 여쭤봤어요',
    code: '인증번호를 여쭤봤어요',
    card_site: `${a.site}에 카드를 넣어도 되는지 여쭤봤어요`,
    item_site: `${a.site}에 비밀 정보를 넣어도 되는지 여쭤봤어요`,
  })[a.form];

export async function askInput(deps: { db: Db; redis: Redis }, limits: PermissionLimits, a: WaitInput & { request: InputRequest }): Promise<Opened> {
  if ((await requestCount(deps.db, a.taskId, 'vault')) >= VAULT_LIMITS.inputRequestsPerTask) return { error: inputTaskLimitText(VAULT_LIMITS.inputRequestsPerTask), reason: 'task_limit' };
  if (await tooManyWaiting(deps.db, a.userId, limits.maxWaiting)) return { error: inputWaitingLimitText(limits.maxWaiting), reason: 'waiting_limit' };

  const { form, site, label = null, once = false, itemId, recordId, chain, cardLast4, purchase, reason, username, channel, topHost, icon, forServer } = a.request;
  const title = inputTitle({ form, site, label });
  const confirm = form === 'card_site' || form === 'item_site';
  const cardSite = form === 'card_site' ? { recordId, chain, purchase: purchase ?? null } : form === 'item_site' ? { recordId, chain } : {};
  const vault: VaultRequestData = { form, site, label, once, result: null, ...(itemId ? { itemId } : {}), ...cardSite };
  return openWait(deps, limits, a, {
    waitingLimit: inputWaitingLimitText(limits.maxWaiting),
    request: { kind: 'vault', vault, emoji: '🔐', title, rows: [], options: [STOP_OPTION] },
    createCard: async (tx, requestId) => {
      const state: VaultCardState = { requestId, taskCardId: a.taskCardId, form, site, label, once, status: 'open', doneText: null, ...(cardLast4 ? { cardLast4 } : {}), ...(reason ? { reason } : {}), ...(username ? { username } : {}), ...(channel ? { channel } : {}), ...(topHost && topHost !== site ? { topHost } : {}), ...(icon ? { icon } : {}), ...(forServer ? { forServer } : {}), ...cardSite };
      // 로그인 카드만 뜨면 왜 뜬 것인지 읽히지 않는다: 그 앞에 한 줄을 둔다. 다시 묻는 카드에는 붙이지 않는다.
      const said = form === 'login' && reason !== 'wrong_password'
        ? await postMessageTx(tx, { userId: a.userId, role: 'pickle', kind: 'text', body: { text: `${site} 로그인 정보를 넣어 주세요.`, [SYSTEM_BODY_FLAG]: true }, clientId: `vault-ask:${a.taskId}:${site}` })
        : null;
      const created = await createVaultCardTx(tx, { userId: a.userId, taskId: a.taskId, requestId, state });
      return { card: created.card, envs: [...(said?.env ? [said.env] : []), ...created.envs] };
    },
    // 확인 카드를 여쭌 것은 값을 넣은 것이 아니다: 「이미 한 일」에 들지 않는 이름으로 남긴다.
    step: { tool: confirm ? 'vault_confirm' : toolOfForm(form), label: stepLabelOf(a.request), input: {} },
    waitingLabel: INPUT_WAITING_LABEL,
    ...(form === 'code' ? { codeSlot: true } : {}),
  });
}

/**
 * 인증번호 대기를 내렸다(10분·`preempt`): 화면이 사라지므로 카드를 `expired` 로 닫는다.
 * 그 사이 답이 확정됐으면 아무것도 하지 않고 false.
 */
export async function expireCode(deps: { db: Db; redis: Redis }, a: { userId: string; taskId: string; requestId: string; now: Date; closedBy?: VaultRequestData['closedBy'] }): Promise<boolean> {
  const envs = await deps.db.transaction(async (tx) => {
    const [r] = await tx.select({ status: permissionRequests.status }).from(permissionRequests).where(eq(permissionRequests.id, a.requestId)).for('update').limit(1);
    const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, a.taskId)).limit(1);
    if (r?.status !== 'open' || task?.status !== 'awaiting_permission') return null;
    return applyVaultAnswerTx(tx, { userId: a.userId, requestId: a.requestId, taskId: a.taskId, result: 'expired', status: 'expired', doneText: a.closedBy === 'yield' ? CODE_YIELDED_DONE_TEXT : null, answerText: '만료', answeredBy: 'app', at: a.now, ...(a.closedBy ? { closedBy: a.closedBy } : {}) });
  });
  if (!envs) return false;
  await announcePermissionAnswer(deps.redis, { userId: a.userId, taskId: a.taskId, requestId: a.requestId, envs });
  return true;
}

export const ACCESS_ON_TEXT = '접근은 이미 켜져 있어 접근 카드를 띄우지 않았다. 하던 일을 잇는다: 로그인 화면이면 저장한 로그인은 vault_fill 로 넣고, 없으면 request_login 을 부른다.';
export const ACCESS_UNKNOWN_TEXT = '보안 서버를 쓸 수 없어 접근 상태를 확인하지 못했다. 접근 카드를 띄우지 않았다. 여기서 멈추고 사용자에게 말한다.';

/** 접근 카드를 띄워도 되는가. 노드에 살아 있는 위임이 있으면 켜져 있다. 키가 없으면 꺼진 것이다. */
export async function accessState(db: Db, vault: SecretVault, userId: string, now: Date): Promise<'on' | 'off' | 'unknown'> {
  const [key] = await db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
  if (!key) return 'off';
  try {
    const { delegations } = await vault.query({ userId, keyIds: [key.keyId] });
    return delegations.some((d) => d.keyId === key.keyId && d.present && d.deadlineMs > now.getTime()) ? 'on' : 'off';
  } catch (e) {
    if (e instanceof VaultError) return 'unknown';
    throw e;
  }
}

/** 이 작업에서 값을 넣는 데 성공한 `vault_fill` 의 (항목, 칸). */
async function filledIn(db: Db, taskId: string): Promise<Array<{ item: string; field: string }>> {
  const rows = await db.select({ input: taskSteps.input, label: taskSteps.label }).from(taskSteps).where(and(eq(taskSteps.taskId, taskId), eq(taskSteps.tool, VAULT_FILL))).orderBy(asc(taskSteps.seq));
  return rows.filter((r) => r.label.endsWith('넣었어요')).map((r) => r.input as { item: string; field: string });
}

/** 이 작업에서 마지막으로 넣은 비밀번호·인증번호의 아이디. 모르면 null. */
export async function filledAccount(db: Db, userId: string, taskId: string): Promise<string | null> {
  const last = (await filledIn(db, taskId)).findLast((f) => f.field === 'password' || f.field === 'totp');
  if (!last) return null;
  const [item] = await db.select({ username: vaultItems.username }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.id, last.item)));
  return item?.username ? oneLine(item.username, 64) || null : null;
}

/** 이 작업에서 이 화면에 넣은 저장 비밀번호가 있는데 로그인 카드를 다시 부르면 그 비밀번호가 맞지 않은 것이다. */
export async function wrongPassword(db: Db, userId: string, taskId: string, host: string): Promise<{ reason: VaultAskReason; username?: string } | null> {
  const ids = (await filledIn(db, taskId)).filter((f) => f.field === 'password').map((f) => f.item);
  if (ids.length === 0) return null;
  const items = await db.select({ id: vaultItems.id, site: vaultItems.site, username: vaultItems.username }).from(vaultItems).where(and(eq(vaultItems.userId, userId), inArray(vaultItems.id, ids)));
  const item = ids.map((id) => items.find((i) => i.id === id)).findLast((i) => i?.site && siteCover(i.site, host) !== null);
  return item ? { reason: 'wrong_password', ...(item.username ? { username: item.username } : {}) } : null;
}

/** 모델이 틀렸다고 했어도, 이 작업에서 이 화면에 인증번호를 넣은 적이 있을 때만 까닭을 보인다. */
export async function codeFilled(db: Db, taskId: string, host: string): Promise<boolean> {
  const asked = await db.select({ vault: permissionRequests.vault }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.kind, 'vault')));
  const codes = new Set(asked.map((r) => r.vault as VaultRequestData).filter((v) => v.form === 'code' && v.site === host).map((v) => v.itemId));
  return (await filledIn(db, taskId)).some((f) => codes.has(f.item));
}

/** 로그인·인증번호 카드가 입력 없이 닫힌 채다(그 뒤에 그 값을 넣은 적이 없다). */
export async function loginBlocked(db: Db, taskId: string): Promise<boolean> {
  const asked = await db.select({ vault: permissionRequests.vault, answeredBy: permissionRequests.answeredBy }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.kind, 'vault'))).orderBy(asc(permissionRequests.createdAt), asc(permissionRequests.id));
  const last = asked.filter((r) => ['login', 'code'].includes((r.vault as VaultRequestData).form)).at(-1);
  if (!last) return false;
  // 바꾸는 말로 닫힌 카드는 결과가 없어 여기에 들지 않는다.
  return ['dismissed', 'forgot', 'expired'].includes((last.vault as VaultRequestData).result ?? '');
}

/** 마지막 입력 카드를 사용자가 거절했다(「넣지 않기」·✕·그만두라는 말). 모름·만료는 거절이 아니다. */
export async function inputRefused(db: Db, taskId: string): Promise<boolean> {
  const [last] = await db.select({ vault: permissionRequests.vault }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.kind, 'vault'))).orderBy(desc(permissionRequests.createdAt), desc(permissionRequests.id)).limit(1);
  return (last?.vault as VaultRequestData | undefined)?.result === 'dismissed';
}

/** 시스템 프롬프트의 비밀 목록. 값·암호문은 읽지 않는다. */
export async function vaultSecrets(db: Db, userId: string): Promise<VaultSecret[]> {
  const rows = await db
    .select({ id: vaultItems.id, kind: vaultItems.kind, site: vaultItems.site, username: vaultItems.username, label: vaultItems.label, sites: vaultItems.sites, totp: vaultItems.totpRecord, cardLast4: vaultItems.cardLast4, cardExp: vaultItems.cardExp, cardHolder: vaultItems.cardHolder, cardZip: vaultItems.cardZip })
    .from(vaultItems)
    .where(eq(vaultItems.userId, userId))
    .orderBy(asc(vaultItems.createdAt), asc(vaultItems.id));
  const cardIds = rows.filter((r) => r.kind === 'card').map((r) => r.id);
  const places = cardIds.length ? await db.select({ itemId: vaultCardSites.itemId, chain: vaultCardSites.chain }).from(vaultCardSites).where(inArray(vaultCardSites.itemId, cardIds)).orderBy(asc(vaultCardSites.confirmedAt)) : [];
  // 작업에 묶이지 않은 맡긴 값은 다음 작업에서도 쓰므로 목록에 싣는다.
  const held = await db
    .select({ id: vaultOneTime.id, label: vaultOneTime.label })
    .from(vaultOneTime)
    .where(and(eq(vaultOneTime.userId, userId), isNull(vaultOneTime.taskId), gt(vaultOneTime.expiresAt, new Date())))
    .orderBy(asc(vaultOneTime.expiresAt), asc(vaultOneTime.id));
  return [...held.map((h): VaultSecret => ({ id: h.id, kind: 'once', label: h.label })), ...rows.map(({ totp, kind, ...r }) => ({ ...r, kind: kind as VaultSecret['kind'], hasTotp: totp !== null, ...(kind === 'login' && r.site && sameServiceSites(r.site).length > 0 ? { sameService: true } : {}), ...(kind === 'card' ? { places: places.filter((p) => p.itemId === r.id).map((p) => p.chain) } : {}) }))];
}

const purchaseText = (p: NonNullable<VaultRequestData['purchase']>): string => `「${p.title}」${p.lines.length ? ` (${p.lines.join(', ')})` : ''}`;

/**
 * 닫힌 입력 대기를 모델에 줄 도구 결과 글로 옮긴다. 값은 담지 않는다.
 * `resumed` 는 컨테이너를 내렸다가 이어 가는 길이다: 묻던 화면은 남아 있지 않다.
 */
export async function inputResultText(db: Db, userId: string, requestId: string, o: { resumed?: boolean } = {}): Promise<string> {
  const [r] = await db.select().from(permissionRequests).where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.userId, userId))).limit(1);
  if (!r) return 'dismissed';
  const data = r.vault as VaultRequestData;
  const forgot = 'forgot — 사용자가 비밀번호를 모른다고 답했다. 로그인 카드를 다시 띄우지 말고, 로그인 없이 할 수 있는 만큼 하고 비밀번호를 찾거나 바꾸는 길을 알려 준다. 「나의 피클」에는 새 로그인을 더하는 단추가 없으니 거기서 저장하라고 하지 않고, 비밀번호를 알게 되면 다시 시켜 달라고(그러면 로그인 카드가 뜬다고) 말한다.';
  // 채팅으로 모른다고 한 것도 단추를 누른 것과 같다.
  if (data.result === 'forgot' && data.what === 'username') return 'forgot — 사용자가 아이디를 모른다고 답했다. 로그인 카드를 다시 띄우지 말고, 로그인 없이 할 수 있는 만큼 하고 사이트의 「아이디 찾기」로 확인하는 길을 알려 준다. 「나의 피클」에는 새 로그인을 더하는 단추가 없으니 거기서 저장하라고 하지 않고, 아이디를 알게 되면 다시 시켜 달라고 말한다.';
  if (data.result === 'forgot') return forgot;
  if (data.form === 'card_site' && data.result === 'dismissed') return `dismissed — ${CARD_REJECTED_TEXT}`;
  if (data.form === 'item_site' && data.result === 'dismissed') return `dismissed — ${SITE_REJECTED_TEXT}`;
  if (data.form === 'item_site' && data.result === 'confirmed') return `확인했다(이 사이트에 비밀 값을 넣기로 했다). 값은 아직 넣지 않았다. ${o.resumed ? '그 화면을 다시 연 뒤' : '같은 화면에서'} vault_fill 을 다시 부른다.`;
  if (data.form === 'item_site' && data.result === 'expired') return 'expired — 카드를 띄운 사이에 저장한 값이 바뀌어 확인을 남기지 않았다. 다시 vault_fill 을 부르면 새로 묻는다.';
  if (r.answeredBy === 'chat') return `dismissed — 사용자가 채팅으로 「${r.answerText}」라고 말해 카드를 닫았다. 저장하거나 켜지 않았다. 그만두라는 말이면 더 하지 않고, 바꾸는 말이면 바꾼 대로 한다.`;
  if (data.result === 'saved' && data.itemId) {
    const [item] = await db.select().from(vaultItems).where(and(eq(vaultItems.id, data.itemId), eq(vaultItems.userId, userId))).limit(1);
    if (item?.kind === 'login') return `saved: ${item.id}, 아이디 「${item.username ?? ''}」`;
    if (item?.kind === 'card') return `saved: ${item.id}, 끝 네 자리 ${item.cardLast4 ?? '????'} · 유효기간 ${item.cardExp ?? '??/??'} · 명의자 「${item.cardHolder ?? ''}」${item.cardZip ? ` · 우편번호 「${item.cardZip}」` : ''}`;
    if (item) return `saved: ${item.id}`;
  }
  if (data.result === 'ready' && data.itemId) {
    const lost = o.resumed && data.form === 'code' ? ' — 다만 인증 화면이 사라졌다. 인증번호를 묻는 화면까지 다시 가야 하고, 번호를 새로 보냈으면 request_code 를 다시 부른다.' : '';
    return `ready: ${data.itemId}${lost}`;
  }
  if (data.result === 'confirmed') {
    const earlier = data.purchase ? null : await purchaseApproval(db, r.taskId);
    const what = data.purchase
      ? `승인된 구매 내용: ${purchaseText(data.purchase)}. 이 승인으로 결제까지 가고, 내용이 같으면 ask_permission 을 다시 부르지 않는다`
      : earlier
        ? `주소를 확인했다. 구매 허락은 앞에서 받은 ${approvalText(earlier)} 그대로이고, 내용이 같으면 다시 묻지 않는다`
        : '주소만 확인했다. 구매 허락은 아니다';
    return `확인했다(${what}). 값은 아직 넣지 않았다. ${o.resumed ? '결제 화면을 다시 연 뒤' : '같은 화면에서'} vault_fill 을 purchase 없이 다시 부른다.`;
  }
  if (data.result === 'expired') {
    if (data.form === 'code') return `expired — ${data.closedBy === 'yield' ? CODE_YIELDED_TEXT : data.closedBy === 'timeout' ? CODE_TIMED_OUT_TEXT : CODE_EXPIRED_TEXT}`;
    return 'expired — 카드를 띄운 사이에 저장한 카드가 바뀌어 확인을 남기지 않았다. 다시 vault_fill 을 부르면 새로 묻는다.';
  }
  if (data.result === 'on') return 'on — 접근이 켜졌다.';
  return 'dismissed — 사용자가 입력하지 않고 닫았다. 다시 묻지 말고 지금까지의 결과로 마무리한다.';
}
