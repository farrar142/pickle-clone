/** 입력 대기(셋째 조각 명세 §8): 로그인·접근 카드를 띄우고, 답을 원래 도구의 결과 글로 옮긴다. */
import { and, asc, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { REQUEST_ACCESS, REQUEST_LOGIN, type VaultSecret } from '@pickle/agent';
import { permissionRequests, vaultItems, type Db } from '@pickle/db';
import { createVaultCardTx } from '@pickle/events';
import { VAULT_LIMITS, type VaultCardState, type VaultForm, type VaultRequestData } from '@pickle/vault';
import { openWait, requestCount, tooManyWaiting, type Opened, type PermissionLimits, type WaitInput } from './permission.js';

export const INPUT_WAITING_LABEL = '입력을 기다리는 중';
const STOP_OPTION = { id: 'stop', label: '그만두기', declines: true };

const NOT_DONE = '이 동작은 하지 않고 지금까지의 결과로 마무리한 뒤 사용자에게 알린다.';
export const inputTaskLimitText = (max: number): string => `입력 요청은 한 작업에 ${max}번까지다. ${NOT_DONE}`;
export const inputWaitingLimitText = (max: number): string => `답을 기다리는 일이 이미 ${max}개다. ${NOT_DONE} 먼저 대기 중인 카드에 답해 달라고 전한다.`;

export type InputForm = Extract<VaultForm, 'login' | 'access'>;

/** 도구 이름 → 카드 종류. */
export const inputFormOf = (tool: string): InputForm | null => (tool === REQUEST_LOGIN ? 'login' : tool === REQUEST_ACCESS ? 'access' : null);

/** 재개 때 도구 결과를 붙일 원래 호출의 이름. */
export const toolOfForm = (form: VaultForm): string => (form === 'access' ? REQUEST_ACCESS : REQUEST_LOGIN);

export const inputTitle = (form: InputForm, site: string | null): string => (form === 'login' ? `${site} 로그인` : '접근이 꺼져 있어요');

const STEP_LABEL: Record<InputForm, string> = { login: '로그인 정보를 여쭤봤어요', access: '접근을 켜 달라고 여쭤봤어요' };

export async function askInput(deps: { db: Db; redis: Redis }, limits: PermissionLimits, a: WaitInput & { form: InputForm; site: string | null }): Promise<Opened> {
  if ((await requestCount(deps.db, a.taskId, 'vault')) >= VAULT_LIMITS.inputRequestsPerTask) return { error: inputTaskLimitText(VAULT_LIMITS.inputRequestsPerTask) };
  if (await tooManyWaiting(deps.db, a.userId, limits.maxWaiting)) return { error: inputWaitingLimitText(limits.maxWaiting) };

  const { form, site } = a;
  const title = inputTitle(form, site);
  const vault: VaultRequestData = { form, site, label: null, once: false, result: null };
  return openWait(deps, limits, a, {
    request: { kind: 'vault', vault, emoji: '🔐', title, rows: [], options: [STOP_OPTION] },
    createCard: (tx, requestId) => {
      const state: VaultCardState = { requestId, form, site, label: null, once: false, status: 'open', doneText: null };
      return createVaultCardTx(tx, { userId: a.userId, taskId: a.taskId, requestId, state });
    },
    step: { tool: toolOfForm(form), label: STEP_LABEL[form], input: {} },
    waitingLabel: INPUT_WAITING_LABEL,
  });
}

/** 시스템 프롬프트의 비밀 목록. 값·암호문은 읽지 않는다. */
export async function vaultSecrets(db: Db, userId: string): Promise<VaultSecret[]> {
  const rows = await db
    .select({ id: vaultItems.id, kind: vaultItems.kind, site: vaultItems.site, username: vaultItems.username, label: vaultItems.label, sites: vaultItems.sites, totp: vaultItems.totpRecord, cardLast4: vaultItems.cardLast4, cardExp: vaultItems.cardExp, cardHolder: vaultItems.cardHolder })
    .from(vaultItems)
    .where(eq(vaultItems.userId, userId))
    .orderBy(asc(vaultItems.createdAt), asc(vaultItems.id));
  return rows.map(({ totp, kind, ...r }) => ({ ...r, kind: kind as VaultSecret['kind'], hasTotp: totp !== null }));
}

/** 닫힌 입력 대기를 모델에 줄 도구 결과 글로 옮긴다. 값은 담지 않는다. */
export async function inputResultText(db: Db, userId: string, requestId: string): Promise<string> {
  const [r] = await db.select().from(permissionRequests).where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.userId, userId))).limit(1);
  if (!r) return 'dismissed';
  const data = r.vault as VaultRequestData;
  if (r.answeredBy === 'chat') return `dismissed — 사용자가 채팅으로 「${r.answerText}」라고 말해 카드를 닫았다. 저장하거나 켜지 않았다. 그만두라는 말이면 더 하지 않고, 바꾸는 말이면 바꾼 대로 한다.`;
  if (data.result === 'saved' && data.itemId) {
    const [item] = await db.select({ username: vaultItems.username }).from(vaultItems).where(and(eq(vaultItems.id, data.itemId), eq(vaultItems.userId, userId))).limit(1);
    if (item) return `saved: ${data.itemId}, 아이디 「${item.username ?? ''}」`;
  }
  if (data.result === 'forgot') return 'forgot — 사용자가 비밀번호를 모른다고 답했다. 로그인 카드를 다시 띄우지 말고, 로그인 없이 할 수 있는 만큼 하고 비밀번호를 찾거나 바꾸는 길을 알려 준다.';
  if (data.result === 'on') return 'on — 접근이 켜졌다.';
  return 'dismissed — 사용자가 입력하지 않고 닫았다. 다시 묻지 말고 지금까지의 결과로 마무리한다.';
}
