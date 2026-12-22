import { and, desc, eq, inArray } from 'drizzle-orm';
import { naverSearchQuery, siteName } from '@pickle/computer';
import { messages, taskSteps, tasks, type Db } from '@pickle/db';
import type { PermissionInput } from '@pickle/agent';
import { openedAddresses } from './address.js';

type Rows = PermissionInput['rows'];

/** 사이트 줄이 이미 있다고 보는 라벨. 「주소」는 배송 주소일 수 있어 넣지 않는다. */
const SITE_LABEL = /사이트|가게|쇼핑몰|판매처/;
/** 말에 적힌 가게 주소의 호스트. 메일 주소(`@` 뒤)는 아니다. */
const HOST_IN_TEXT = /(?<![@\w.-])(?:https?:\/\/)?((?:(?:[a-z0-9-]+\.)+(?:com|kr|net|org|io|test)|localhost|(?:\d{1,3}\.){3}\d{1,3}))(?![\w-]|\.\w)/i;
/** 최근 사이트를 고를 때 살피는 `browser_open` 기록 수. */
const SCAN_LIMIT = 20;

/** 페이지 주소가 가게일 수 있으면 그 이름. 검색 결과 페이지와 브라우저 내부 페이지는 아니다. */
export const shopOf = (url: string | null | undefined): string | null => (url && !naverSearchQuery(url) ? siteName(url) : null);

/** 가장 최근에 누르거나 허락을 여쭌 작업들이 연 사이트 가운데 마지막 것. */
async function recentShop(db: Db, userId: string): Promise<string | null> {
  const acted = db
    .select({ id: taskSteps.taskId })
    .from(taskSteps)
    .where(inArray(taskSteps.tool, ['browser_click', 'browser_type', 'vault_fill', 'ask_permission']));
  const steps = await db
    .select({ input: taskSteps.input, label: taskSteps.label })
    .from(taskSteps)
    .innerJoin(tasks, eq(tasks.id, taskSteps.taskId))
    .where(and(eq(tasks.userId, userId), eq(taskSteps.tool, 'browser_open'), inArray(taskSteps.taskId, acted)))
    .orderBy(desc(taskSteps.startedAt))
    .limit(SCAN_LIMIT);
  const [last] = openedAddresses(steps.map((s) => ({ url: (s.input as { url?: string } | null)?.url ?? null, label: s.label })));
  return shopOf(last);
}

/**
 * 허락 카드에 가게가 빠졌으면 첫 줄로 채운다(둘째 조각 명세 §6, #252). 지금 연 페이지가 먼저고, 열지 않고 묻는 카드는
 * 부탁에 적힌 주소, 그것도 없으면 최근에 일한 사이트를 「최근 연 사이트」로 적는다(지금 연 곳이라고 말하지 않는다).
 */
export async function withSiteRow(db: Db, o: { userId: string; messageId: string | null; pageUrl: string | null; input: PermissionInput }): Promise<PermissionInput> {
  let label = '사이트';
  let site = shopOf(o.pageUrl);
  if (!site && o.messageId) {
    const [m] = await db.select({ body: messages.body }).from(messages).where(eq(messages.id, o.messageId)).limit(1);
    site = HOST_IN_TEXT.exec((m?.body as { text?: string } | undefined)?.text ?? '')?.[1]?.replace(/^www\./, '') ?? null;
  }
  if (!site) {
    label = '최근 연 사이트';
    site = await recentShop(db, o.userId);
  }
  if (!site || hasSite(o.input, site)) return o.input;
  const rows: Rows = [{ label, value: site.slice(0, 80) }, ...o.input.rows];
  return { ...o.input, rows };
}

const hasSite = (input: PermissionInput, site: string): boolean =>
  input.rows.some((r) => SITE_LABEL.test(r.label) || r.value.includes(site)) || input.title.includes(site);
