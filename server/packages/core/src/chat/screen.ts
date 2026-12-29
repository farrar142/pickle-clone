// 화면 카드(명세 16 §3). 작업·용건에 딸리지 않는 카드라 사용자에게만 속한다.
import type { Redis } from 'ioredis';
import { openableScreens, SCREEN_LABELS, type AgentCall } from '@pickle/agent';
import type { Db } from '@pickle/db';
import { insertCard, publishEnvelope } from '@pickle/events';
import { parseFeedbackEmail, SCREEN_CARD_REF, type ScreenCardState } from '@pickle/protocol';
import type { SettingResult } from '../base/settings.js';

export const screenOptions = (env: NodeJS.ProcessEnv = process.env): { feedback: boolean } => ({ feedback: parseFeedbackEmail(env.FEEDBACK_EMAIL) !== null });

const MAX_QUERY = 40;

export async function runScreenTools(c: { db: Db; redis: Redis; userId: string }, calls: AgentCall[]): Promise<SettingResult[]> {
  const out: SettingResult[] = [];
  const shown = new Set<string>();
  for (const call of calls) {
    const input = (call.input ?? {}) as { target?: unknown; query?: unknown };
    const target = openableScreens(screenOptions()).find((t) => t === input.target);
    if (!target) {
      out.push({ call, ok: false, text: '열 수 없는 화면이다. 열었다고 말하지 않는다.' });
      continue;
    }
    if (!shown.has(target)) {
      shown.add(target);
      const query = typeof input.query === 'string' ? input.query.trim().slice(0, MAX_QUERY) : '';
      const state: ScreenCardState = { target, text: SCREEN_LABELS[target].text, buttonLabel: SCREEN_LABELS[target].button, ...(query ? { query } : {}) };
      const { envs } = await c.db.transaction((tx) => insertCard(tx, { userId: c.userId, bundleRef: SCREEN_CARD_REF, state }));
      for (const env of envs) await publishEnvelope(c.redis, c.userId, env);
    }
    out.push({ call, ok: true, text: `「${SCREEN_LABELS[target].button}」 단추를 올렸다. 아직 바뀐 것은 없다.` });
  }
  return out;
}
