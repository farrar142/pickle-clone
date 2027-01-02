import { describe, expect, it } from 'vitest';
import type { CallEndReason } from '@pickle/protocol';
import { Conversation, PHRASES, TIMING, type ConversationIo, type TurnRequest } from '../src/conversation.js';
import { loudness, ManualClock, quiet, settle, tone } from './voiceHelpers.js';

function setup(maxMs: number | null = null) {
  const clock = new ManualClock();
  /** 받아쓰기 결과. null 은 게이트웨이의 「말이 아니어서 버림」. */
  const heard: Array<string | null> = [];
  const spoken: string[] = [];
  const saved: Array<[string, number, string, boolean?]> = [];
  const ended: Array<[CallEndReason, string?]> = [];
  const turns: TurnRequest[] = [];
  let answers: (text: string) => AsyncIterable<string> = async function* () {
    yield '네, 듣고 있어요.';
  };
  /** 재생을 붙잡아 둔다(끼어들 틈). */
  let hold: Promise<void> | null = null;
  let release = () => {};
  const labels: string[] = [];
  const marker = (text: string): Int16Array => {
    const frame = new Int16Array(2400);
    frame[0] = labels.push(text) - 1;
    return frame;
  };
  const io: ConversationIo = {
    clock,
    maxMs,
    detect: loudness,
    transcribe: async () => {
      const next = heard.shift();
      return next === undefined ? '' : next;
    },
    synth: async function* (text) {
      yield marker(text);
    },
    play: async (frames, signal) => {
      let played = 0;
      for await (const f of frames) {
        spoken.push(labels[f[0]!]!);
        if (hold) await Promise.race([hold, new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }))]);
        if (signal.aborted) break;
        played += f.length;
      }
      return played;
    },
    phrase: async (text) => [marker(text)],
    turn: (input) => {
      turns.push(input);
      return answers(input.text);
    },
    saveUser: async (n, text) => {
      saved.push(['user', n, text]);
      return `m${n}`;
    },
    saveReply: async (n, text, cut) => void saved.push(['pickle', n, text, cut]),
    end: (reason, phrase) => void ended.push([reason, ...(phrase ? [phrase] : [])] as [CallEndReason, string?]),
  };
  const conversation = new Conversation(io);
  const hear = async (...pcm: Int16Array[]) => {
    for (const p of pcm) await conversation.hear(p);
    await settle();
  };
  const say = (text: string | null) => {
    heard.push(text);
    return hear(tone(800), quiet(700));
  };
  return {
    clock,
    conversation,
    heard,
    spoken,
    saved,
    ended,
    turns,
    hear,
    say,
    answer: (fn: typeof answers) => void (answers = fn),
    holdPlayback: () => {
      hold = new Promise<void>((r) => (release = r));
    },
    releasePlayback: async () => {
      hold = null;
      release();
      await settle();
    },
  };
}

describe('통화의 듣고 말하기', () => {
  it('말이 끝나면 답을 문장마다 합성하고 말풍선 둘을 남긴다', async () => {
    const c = setup();
    c.answer(async function* () {
      yield '좋아요. 금요일';
      yield '로 할게요.';
    });
    await c.say('식당 잡아 줘');
    expect(c.spoken).toEqual(['좋아요.', '금요일로 할게요.']);
    expect(c.saved).toEqual([
      ['user', 1, '식당 잡아 줘'],
      ['pickle', 1, '좋아요. 금요일로 할게요.', false],
    ]);
    await expect(c.turns[0]!.confirmed).resolves.toBe('m1');
  });

  it('첫 소리 전 1.5초 안에 다시 말하면 앞말에 이어 붙인다', async () => {
    const c = setup();
    c.answer(async function* (text) {
      if (!text.includes('두 명')) await new Promise(() => {});
      yield '알겠어요.';
    });
    await c.say('금요일 일곱 시');
    await c.say('두 명');
    expect(c.turns.map((t) => t.text)).toEqual(['금요일 일곱 시', '금요일 일곱 시 두 명']);
    expect(c.turns[0]!.signal.aborted).toBe(true);
    await expect(c.turns[0]!.confirmed).rejects.toThrow();
    expect(c.saved).toEqual([
      ['user', 1, '금요일 일곱 시 두 명'],
      ['pickle', 1, '알겠어요.', false],
    ]);
  });

  it('1.5초가 지나면 소리가 없어도 말이 확정되고, 1.2초에 짧은 말을 먼저 튼다', async () => {
    const c = setup();
    c.answer(async function* () {
      await new Promise(() => {});
      yield '';
    });
    await c.say('안녕');
    await c.clock.advance(TIMING.fillerMs);
    expect(c.spoken).toEqual([PHRASES.filler]);
    expect(c.saved).toEqual([]);
    await c.clock.advance(TIMING.appendMs);
    expect(c.saved).toEqual([['user', 1, '안녕']]);
    await c.conversation.stop();
  });

  it('말하는 중에 끼어들면 멈추고, 들려준 데까지를 남긴 뒤 새 말에 답한다', async () => {
    const c = setup();
    c.answer(async function* (text) {
      yield text === '아니 토요일' ? '토요일이요.' : '금요일이요.';
    });
    c.holdPlayback();
    await c.say('언제였지');
    c.heard.push('아니 토요일');
    await c.hear(tone(800));
    await c.releasePlayback();
    await c.hear(quiet(700));
    expect(c.spoken).toEqual(['금요일이요.', '토요일이요.']);
    // 첫 문장은 한 표본도 못 나가 말풍선이 없다.
    expect(c.saved).toEqual([
      ['user', 1, '언제였지'],
      ['user', 2, '아니 토요일'],
      ['pickle', 2, '토요일이요.', false],
    ]);
  });

  it.each([
    ['받아 적은 글이 비었다', ''],
    ['피클의 말이 되돌아왔다', '금요일이 비어 있어요'],
  ])('끼어든 것이 말이 아니면 이어서 말한다: %s', async (_name, text) => {
    const c = setup();
    c.answer(async function* () {
      yield '금요일이 비어 있어요.';
    });
    c.holdPlayback();
    await c.say('언제 돼');
    c.heard.push(text);
    await c.hear(tone(800), quiet(700));
    await c.releasePlayback();
    expect(c.spoken).toEqual(['금요일이 비어 있어요.', '금요일이 비어 있어요.']);
    expect(c.turns).toHaveLength(1);
    expect(c.saved.at(-1)).toEqual(['pickle', 1, '금요일이 비어 있어요.', false]);
  });

  it('말하는 중의 짧은 맞장구는 말로 치지 않는다', async () => {
    const c = setup();
    c.holdPlayback();
    await c.say('안녕');
    c.heard.push('응');
    await c.hear(tone(200), quiet(700));
    await c.releasePlayback();
    expect(c.turns).toHaveLength(1);
  });

  it('두 번 이어 못 알아들으면 다시 말해 달라고 한다', async () => {
    const c = setup();
    await c.say('');
    expect(c.spoken).toEqual([]);
    await c.say('');
    expect(c.spoken).toEqual([PHRASES.cantHear]);
  });

  it('말이 아니라고 버린 소리는 못 알아들은 것으로 세지 않는다', async () => {
    const c = setup();
    await c.say('');
    await c.say(null);
    await c.say(null);
    expect(c.spoken).toEqual([]);
    await c.say('');
    expect(c.spoken).toEqual([PHRASES.cantHear]);
    expect(c.turns).toEqual([]);
  });

  it('피클이 조용할 때도 아주 짧은 소리는 받아쓰지 않고 세지 않는다', async () => {
    const c = setup();
    c.heard.push('감사합니다');
    for (let i = 0; i < 3; i++) await c.hear(tone(128), quiet(700));
    expect(c.heard).toEqual(['감사합니다']);
    expect(c.turns).toEqual([]);
    expect(c.spoken).toEqual([]);
  });

  it.each(['네', '응', '어'])('짧은 대답은 산다: %s', async (word) => {
    const c = setup();
    c.heard.push(word);
    await c.hear(tone(224), quiet(700));
    expect(c.turns.map((t) => t.text)).toEqual([word]);
  });

  it('확정 전에 짧은 소음이 끼면 앞말로 답한다', async () => {
    const c = setup();
    c.answer(async function* () {
      if (c.turns.length === 1) await new Promise(() => {});
      yield '알겠어요.';
    });
    await c.say('금요일 일곱 시');
    await c.hear(tone(128), quiet(700));
    expect(c.turns.map((t) => t.text)).toEqual(['금요일 일곱 시', '금요일 일곱 시']);
    expect(c.saved).toEqual([
      ['user', 1, '금요일 일곱 시'],
      ['pickle', 1, '알겠어요.', false],
    ]);
  });

  it('20초 조용하면 한 번 묻고, 40초 더 조용하면 끊는다. 음소거(소리 없음)는 세지 않는다', async () => {
    const c = setup();
    await c.clock.advance(10 * 60_000);
    await c.hear(quiet(19_000));
    expect(c.spoken).toEqual([]);
    await c.hear(quiet(1000));
    expect(c.spoken).toEqual([PHRASES.listening]);
    await c.hear(quiet(39_000));
    expect(c.ended).toEqual([]);
    await c.hear(quiet(1000));
    expect(c.ended).toEqual([['silence']]);
  });

  it('상한이 있으면 1분 전에 알리고 상한에 끊는다', async () => {
    const c = setup(30 * 60_000);
    c.conversation.start();
    await c.clock.advance(29 * 60_000);
    expect(c.spoken).toEqual([PHRASES.warn]);
    await c.clock.advance(60_000);
    expect(c.ended).toEqual([['max_length']]);
  });

  it('상한이 없으면 길이로 끊지 않는다', async () => {
    const c = setup();
    c.conversation.start();
    await c.clock.advance(5 * 60 * 60_000);
    expect(c.spoken).toEqual([]);
    expect(c.ended).toEqual([]);
  });

  it('연습 전화를 건 답은 들려준 말 대신 고정 문구만 남긴다', async () => {
    const c = setup();
    c.answer(async function* () {
      c.turns.at(-1)!.keepOnly('카드를 띄웠어요.');
      yield '알겠어요. ';
      yield '카드를 띄웠어요.';
    });
    await c.say('치과에 전화해');
    c.clock.advance(1_500);
    await settle();
    expect(c.saved.at(-1)).toEqual(['pickle', 1, '카드를 띄웠어요.', false]);
  });

  it('20초 안에 첫 문장이 없으면 사과하고, 두 번 이어지면 끝낸다', async () => {
    const c = setup();
    c.answer(async function* () {
      await new Promise(() => {});
      yield '';
    });
    await c.say('안녕');
    await c.clock.advance(TIMING.stallMs);
    expect(c.spoken).toEqual([PHRASES.filler, PHRASES.sorry]);
    expect(c.turns[0]!.signal.aborted).toBe(true);
    await c.say('여보세요');
    await c.clock.advance(TIMING.stallMs);
    expect(c.ended).toEqual([['model_stall', PHRASES.sorry]]);
  });

  it('인식이 실패하면 안내하고 voice_unavailable 로 끝낸다', async () => {
    const c = setup();
    const conversation = new Conversation({
      clock: c.clock,
      detect: loudness,
      transcribe: async () => {
        throw new Error('stt_closed');
      },
      end: (reason: CallEndReason, phrase?: string) => void c.ended.push([reason, phrase]),
    } as unknown as ConversationIo);
    await conversation.hear(tone(800));
    await conversation.hear(quiet(700));
    await settle();
    expect(c.ended).toEqual([['voice_unavailable', PHRASES.unavailable]]);
  });

  it('안내는 말하는 틈에 한 번 틀고, 끊기를 부른 답은 다 말한 뒤에 끊는다', async () => {
    const c = setup();
    await c.hear(tone(800));
    c.conversation.notify('카드를 띄웠어요');
    expect(c.spoken).toEqual([]);
    c.heard.push('');
    await c.hear(quiet(700));
    await c.clock.advance(TIMING.noticeRetryMs);
    expect(c.spoken).toEqual(['카드를 띄웠어요']);

    c.holdPlayback();
    await c.say('끊어');
    c.turns[0]!.hangUp();
    expect(c.ended).toEqual([]);
    await c.releasePlayback();
    expect(c.ended).toEqual([['user']]);
  });
});
