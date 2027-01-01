import { eq } from 'drizzle-orm';
import { users } from '@pickle/db';
import { EDGE_LANGUAGE_VOICES, selectableVoices, type CallVoice } from '@pickle/protocol';
import type { AppContext } from '../app.js';

/**
 * 「목소리」 줄에 내는 목록: 쓰는 합성 어댑터가 준 것만이다. 둘 미만이면 비운다.
 * 제 언어의 목소리 하나로만 통화하는 언어([EDGE_LANGUAGE_VOICES])에는 고를 것이 없다.
 * `all` 은 저장한 목소리가 아직 있는지 보는 데 쓴다. 통화가 꺼졌거나 어댑터가 답하지 않으면 null.
 */
export async function pickleVoices(ctx: AppContext, userId: string): Promise<{ all: CallVoice[]; shown: CallVoice[] } | null> {
  if (!ctx.calls.enabled) return null;
  try {
    const all = await ctx.previewTts.voices();
    const [u] = await ctx.db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
    return { all, shown: EDGE_LANGUAGE_VOICES[u?.locale ?? 'ko'] ? [] : selectableVoices(all) };
  } catch (e) {
    console.warn(JSON.stringify({ level: 'warn', event: 'voice_list_failed', error: e instanceof Error ? e.name : typeof e }));
    return null;
  }
}
