import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { naverSearchQuery, siteName } from '@pickle/computer';
import { messages, taskSteps, tasks, type Db, notRewound } from '@pickle/db';
import type { PermissionInput } from '@pickle/agent';
import { isSpoken } from '@pickle/protocol';
import { openedAddresses } from '@pickle/core/base/address.js';

type Rows = PermissionInput['rows'];

/** 사이트 줄이 이미 있다고 보는 라벨. 「주소」는 배송 주소일 수 있어 넣지 않는다. */
const SITE_LABEL = /사이트|가게|쇼핑몰|판매처/;
/** 말에 적힌 가게 주소의 호스트. 메일 주소(`@` 뒤)는 아니다. */
const HOST_IN_TEXT = /(?<![@\w.-])(?:https?:\/\/)?((?:(?:[a-z0-9-]+\.)+(?:com|kr|net|org|io|test)|localhost|(?:\d{1,3}\.){3}\d{1,3}))(?![\w-]|\.\w)/i;
/** 가게 이름을 적는 줄. 같은 이름의 다른 주소를 가리려고 주소를 함께 보인다(#298). */
const SHOP_NAME_LABEL = /^(?:가게|사이트|쇼핑몰)$/;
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
    .where(and(eq(tasks.userId, userId), isNull(tasks.peerErrandId), eq(taskSteps.tool, 'browser_open'), inArray(taskSteps.taskId, acted)))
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
    const [m] = await db.select({ body: messages.body }).from(messages).where(and(eq(messages.id, o.messageId), notRewound)).limit(1);
    // 통화에서 받아 적은 말에서는 가게를 뽑지 않는다(명세 07 §7).
    site = HOST_IN_TEXT.exec(isSpoken(m?.body) ? '' : ((m?.body as { text?: string } | undefined)?.text ?? ''))?.[1]?.replace(/^www\./, '') ?? null;
  }
  if (!site) {
    label = '최근 연 사이트';
    site = await recentShop(db, o.userId);
  }
  if (!site) return o.input;
  // 지금 연 페이지의 주소만 가게 이름 곁에 붙인다: 짐작한 주소는 그 가게의 것이 아닐 수 있다.
  const at = o.input.rows.findIndex((r) => SHOP_NAME_LABEL.test(r.label.trim()) && !HOST_IN_TEXT.test(r.value) && !r.value.toLowerCase().includes(site!));
  if (at >= 0 && shopOf(o.pageUrl) === site) return { ...o.input, rows: o.input.rows.map((r, i) => (i === at ? { ...r, value: withHost(r.value, site!) } : r)) };
  if (hasSite(o.input, site)) return o.input;
  const rows: Rows = [{ label, value: site.slice(0, 80) }, ...o.input.rows];
  return { ...o.input, rows };
}

/** 80자 안에서 이름을 줄여서라도 주소는 다 보인다. */
const withHost = (name: string, host: string): string => `${name.slice(0, Math.max(0, 77 - host.length))} (${host})`.slice(0, 80);

const hasSite = (input: PermissionInput, site: string): boolean =>
  input.rows.some((r) => SITE_LABEL.test(r.label) || r.value.includes(site)) || input.title.includes(site);
