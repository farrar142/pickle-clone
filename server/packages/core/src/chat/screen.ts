// 화면 카드(명세 16 §3). 작업·용건에 딸리지 않는 카드라 사용자에게만 속한다.
import { and, desc, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { openableScreens, SCREEN_LABELS, sharingCardText, type AgentCall } from '@pickle/agent';
import { contacts, devices, type Db } from '@pickle/db';
import { contactNames, insertCard, publishEnvelope } from '@pickle/events';
import { parseFeedbackEmail, phoneIdentityOn, SCREEN_CARD_REF, type ScreenCardState } from '@pickle/protocol';
import type { SettingResult } from '../base/settings.js';

export const screenOptions = (env: NodeJS.ProcessEnv = process.env): { feedback: boolean; identity: boolean } => ({ feedback: parseFeedbackEmail(env.FEEDBACK_EMAIL) !== null, identity: phoneIdentityOn(env) });

/** 마지막으로 접속한 기기가 아이폰인가. 화면 밝기·테마는 아이폰 앱에만 있다(명세 16 §10). */
export async function usesIphone(db: Db, userId: string): Promise<boolean> {
  const [last] = await db.select({ model: devices.model }).from(devices).where(eq(devices.userId, userId)).orderBy(desc(devices.lastSeenAt)).limit(1);
  return /^(iPhone|iPad|iPod)/.test(last?.model ?? '');
}

const THEME_WORDS = /어둡|어두[운워]|밝게|밝기|다크|라이트\s*모드|야간\s*모드|테마/;
/** 함께 말한 것이 있으면 그것 때문에 `display` 를 연다. */
const OTHER_DISPLAY_WORDS = /글씨|글자|폰트|말풍선|색|사진|숨|안\s*보이/;
const THEME_ONLY_TEXT = '안드로이드 앱에는 화면 밝기·테마 설정이 없다. 휴대폰 설정에서 바꾼다고 말한다. 열었다고 말하지 않는다.';

const MAX_QUERY = 40;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ownContact(db: Db, userId: string, id: unknown): Promise<string | null> {
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  const [row] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, id), eq(contacts.userId, userId)));
  return row?.id ?? null;
}

/** [c.said] 는 이번에 사용자가 한 말이다. */
export async function runScreenTools(c: { db: Db; redis: Redis; userId: string; said: string }, calls: AgentCall[]): Promise<SettingResult[]> {
  const out: SettingResult[] = [];
  const shown = new Set<string>();
  for (const call of calls) {
    const input = (call.input ?? {}) as { target?: unknown; query?: unknown; contactId?: unknown; about?: unknown };
    const target = openableScreens(screenOptions()).find((t) => t === input.target);
    if (!target) {
      out.push({ call, ok: false, text: '열 수 없는 화면이다. 열었다고 말하지 않는다.' });
      continue;
    }
    if (target === 'display' && THEME_WORDS.test(c.said) && !OTHER_DISPLAY_WORDS.test(c.said) && !(await usesIphone(c.db, c.userId))) {
      out.push({ call, ok: false, text: THEME_ONLY_TEXT });
      continue;
    }
    const contactId = target === 'contact' ? await ownContact(c.db, c.userId, input.contactId) : null;
    if (target === 'contact' && !contactId) {
      out.push({ call, ok: false, text: '내 연락처의 id 가 아니다. 열었다고 말하지 않는다.' });
      continue;
    }
    const key = `${target}:${contactId ?? ''}`;
    if (!shown.has(key)) {
      shown.add(key);
      const query = typeof input.query === 'string' ? input.query.trim().slice(0, MAX_QUERY) : '';
      const state: ScreenCardState = { target, text: contactId && input.about === 'sharing' ? sharingCardText((await contactNames(c.db, c.userId)).get(contactId)?.label ?? '') : SCREEN_LABELS[target].text, buttonLabel: SCREEN_LABELS[target].button, ...(query ? { query } : {}), ...(contactId ? { contactId } : {}) };
      const { envs } = await c.db.transaction((tx) => insertCard(tx, { userId: c.userId, bundleRef: SCREEN_CARD_REF, state }));
      for (const env of envs) await publishEnvelope(c.redis, c.userId, env);
    }
    out.push({ call, ok: true, text: `「${SCREEN_LABELS[target].button}」 단추를 올렸다. 아직 바뀐 것은 없다.` });
  }
  return out;
}
