import type { SttSession } from '@pickle/voice';
import type { Clock } from './conversation.js';

const STT_FINAL_MS = 15_000;

/** 끝난 말마다 하나씩 오는 `final` 을 차례로 짝짓는다. 말이 아닌 소리였으면 null 이다. */
export function transcriber(open: Promise<SttSession>, clock: Clock): (pcm: Int16Array) => Promise<string | null> {
  const waiting: Array<{ resolve: (text: string | null) => void; reject: (e: Error) => void }> = [];
  let failure: Error | null = null;
  const ready = open.then((s) => {
    s.onFinal((text, noSpeech) => waiting.shift()?.resolve(noSpeech ? null : text));
    s.onError((e) => {
      failure = e;
      for (const w of waiting.splice(0)) w.reject(e);
    });
    return s;
  });
  ready.catch(() => {});
  return async (pcm) => {
    const s = await ready;
    if (failure) throw failure;
    let cancel = () => {};
    const final = new Promise<string | null>((resolve, reject) => {
      waiting.push({ resolve, reject });
      cancel = clock.after(STT_FINAL_MS, () => reject(new Error('stt_timeout')));
    });
    s.push(pcm);
    s.end();
    return final.finally(cancel);
  };
}
