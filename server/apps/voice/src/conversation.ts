// 통화 한 번의 듣고 말하기(명세 07 §4·§5). 방·DB·바깥 것은 `ConversationIo` 로만 만난다.
import { errorKind } from '@pickle/agent';
import type { CallEndReason } from '@pickle/protocol';
import { heardPart, isEcho, SentenceBuffer } from './text.js';
import { Segmenter, type SegmentEvent, type SpeechDetector } from './vad.js';

export const PHRASES = {
  listening: '듣고 있어요',
  cantHear: '잘 안 들려요. 다시 말해 주시겠어요?',
  filler: '음,',
  sorry: '미안해요, 잠깐 문제가 있었어요. 다시 말해 주세요.',
  unavailable: '지금은 말소리를 처리할 수 없어요. 채팅으로 이어 갈게요',
  restart: '잠시 뒤에 다시 걸어 주세요',
  warn: '곧 통화 시간이 끝나요',
} as const;

export const TIMING = {
  /** 이 안에 다시 말하면 앞말에 이어 붙인다. */
  appendMs: 1500,
  /** 이보다 긴 말소리면 끼어든 것으로 본다. */
  bargeInMs: 500,
  /** 이보다 짧은 말소리는 받아쓰지 않는다. 합성 음성의 「네」「응」「어」는 224ms 이상, 짧은 소음은 96~160ms. */
  minVoicedMs: 192,
  fillerMs: 1200,
  stallMs: 20_000,
  /** 마이크 소리의 침묵(음소거면 소리가 안 와서 세지 않는다). */
  listeningSilenceMs: 20_000,
  endSilenceMs: 60_000,
  /** 안내할 틈이 없을 때 다시 보는 간격. */
  noticeRetryMs: 500,
  /** 상한에 끊기 이만큼 전에 알린다. */
  warnBeforeMs: 60_000,
} as const;

export interface Clock {
  now(): number;
  /** 돌려준 함수를 부르면 거둔다. */
  after(ms: number, fn: () => void): () => void;
}

export interface TurnRequest {
  text: string;
  /** 끼어들거나 말이 이어 붙으면 끊긴다. */
  signal: AbortSignal;
  /** 말이 확정되면(이어 붙이기 기다림이 끝나면) 저장한 말풍선 id. 끊기면 거절된다. */
  confirmed: Promise<string>;
  /** 이 답을 다 말한 뒤 통화를 끊는다. */
  hangUp: () => void;
  /** 이 답의 말풍선에는 들려준 말 대신 이 글만 남긴다(연습 전화의 고정 문구). */
  keepOnly: (text: string) => void;
  /** 이 답은 개선용 표본에 담아도 된다(명세 21 §16.23). */
  clean?: () => void;
}

export interface ConversationIo {
  clock: Clock;
  /** `CALLS_MAX_MINUTES`. 없으면 길이로 끊지 않는다. */
  maxMs?: number | null;
  detect: SpeechDetector;
  /** 말이 아닌 소리였으면 null. */
  transcribe(pcm: Int16Array): Promise<string | null>;
  synth(text: string, signal: AbortSignal): AsyncIterable<Int16Array>;
  /** 내보낸 표본 수를 돌려준다. */
  play(frames: AsyncIterable<Int16Array>, signal: AbortSignal): Promise<number>;
  /** 미리 만들어 둔 말. */
  phrase(text: string): Promise<Int16Array[]>;
  turn(input: TurnRequest): AsyncIterable<string>;
  saveUser(n: number, text: string): Promise<string>;
  saveReply(n: number, text: string, cut: boolean, clean: boolean): Promise<void>;
  /** 통화를 끝내야 한다. `phrase` 는 끊기 전에 틀 말. */
  end(reason: CallEndReason, phrase?: string): void;
}

/** 확정 전·답하는 중인 한 말. */
interface Draft {
  parts: string[];
  speaking: boolean;
  pending: number;
  endedAt: number;
  /** 저장했다(더 이어 붙이지 않는다). */
  saved: boolean;
  /** 피클이 소리를 내는 중에 시작한 말. 메아리·맞장구를 거른다. */
  overPickle: boolean;
  /** 말소리였는데 글이 빈 적이 있다. 소음·메아리는 세지 않는다. */
  unheard: boolean;
}

class Queue {
  private readonly items: string[] = [];
  private closed = false;
  private wake: () => void = () => {};

  push(s: string): void {
    this.items.push(s);
    this.wake();
  }

  close(): void {
    this.closed = true;
    this.wake();
  }

  async next(): Promise<string | null> {
    for (;;) {
      const s = this.items.shift();
      if (s !== undefined) return s;
      if (this.closed) return null;
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

interface Reply {
  clean?: boolean;
  draft: Draft;
  n: number;
  turn: AbortController;
  queue: Queue;
  /** 지금 내는 소리를 끊는다. */
  playing: AbortController | null;
  paused: boolean;
  resume: () => void;
  discarded: boolean;
  /** 답의 첫 소리를 냈다. */
  sounded: boolean;
  heard: string[];
  /** 지금·방금 말한 문장(메아리 거르기). */
  saying: string[];
  cancel: Array<() => void>;
  /** 다 말하면 끊는다. */
  hangUp: boolean;
  /** 말풍선에 들려준 말 대신 남길 글. */
  only?: string;
  confirm: (messageId: Promise<string>) => void;
  reject: (e: Error) => void;
}

class TtsError extends Error {}

export class Conversation {
  private readonly segmenter: Segmenter;
  private feeding: Promise<void> = Promise.resolve();
  private segment: Draft | null = null;
  /** 마지막으로 답을 시작한 말. */
  private draft: Draft | null = null;
  private reply: Reply | null = null;
  private lane: Promise<void> = Promise.resolve();
  private writes: Promise<unknown> = Promise.resolve();
  private phrasePlaying: AbortController | null = null;
  private phraseText = '';
  private speaking = false;
  private voiced = false;
  private turns = 0;
  private empties = 0;
  private stalls = 0;
  private silentSamples = 0;
  private prompted = false;
  private stopped = false;
  private readonly timers: Array<() => void> = [];

  constructor(private readonly io: ConversationIo) {
    this.segmenter = new Segmenter(io.detect, (e) => this.onSegment(e));
  }

  /** 양쪽이 방에 들어왔고 사용량 한도가 꺼져 있다(켜져 있으면 [meterCall] 이 시간을 본다). */
  start(): void {
    const { maxMs } = this.io;
    if (!maxMs) return;
    this.timers.push(
      this.io.clock.after(Math.max(0, maxMs - TIMING.warnBeforeMs), () => void this.say(PHRASES.warn)),
      this.io.clock.after(maxMs, () => this.io.end('max_length')),
    );
  }

  /** 사용자 마이크 소리(PCM16 mono 16kHz). */
  hear(pcm: Int16Array): Promise<void> {
    this.feeding = this.feeding
      .then(async () => {
        if (this.stopped) return;
        await this.segmenter.push(pcm);
        this.countSilence(pcm.length);
      })
      .catch((e) => console.error('[voice] 소리 처리 실패', errorKind(e)));
    return this.feeding;
  }

  /** 마이크가 꺼졌다. 하던 말은 거기서 끝난다. */
  muted(): void {
    this.feeding = this.feeding.then(() => this.segmenter.flush());
  }

  /** 시험(`/__dev/calls/{id}/say`): 알아들은 말을 바로 넣는다. */
  type(text: string): void {
    if (this.stopped) return;
    this.resetSilence();
    this.draft = null;
    this.decide({ parts: [text], speaking: false, pending: 0, endedAt: this.io.clock.now(), saved: false, overPickle: false, unheard: false });
  }

  /** 사용자 말·답과 겹치지 않는 틈에 한 번 튼다. */
  notify(text: string): void {
    this.whenIdle(() => void this.say(text));
  }

  /** 사용자 말·답이 없는 틈에 한 번 부른다. */
  whenIdle(fn: () => void): void {
    if (this.stopped) return;
    if (this.speaking || this.reply || this.draft?.pending) return void this.timers.push(this.io.clock.after(TIMING.noticeRetryMs, () => this.whenIdle(fn)));
    fn();
  }

  /** 답과 겹치지 않게 미리 만든 말을 튼다. */
  say(text: string): Promise<void> {
    this.lane = this.lane.then(async () => {
      if (this.stopped) return;
      await this.playPhrase(text);
      this.resetSilence();
    });
    return this.lane;
  }

  /** 지금까지 맡은 답과 말을 다 하고 저장할 때까지. */
  async settled(): Promise<void> {
    await this.lane;
    await this.writes;
  }

  /** 듣기·답을 멈추고, 말한 데까지를 저장한다. 끝내기 전에 `phrase` 를 튼다. */
  async stop(phrase?: string): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const cancel of this.timers) cancel();
    this.phrasePlaying?.abort();
    this.discard();
    await this.lane;
    await this.writes;
    if (phrase) await this.playPhrase(phrase);
  }

  private async playPhrase(text: string): Promise<void> {
    const ac = new AbortController();
    this.phrasePlaying = ac;
    this.phraseText = text;
    try {
      const frames = await this.io.phrase(text);
      await this.io.play((async function* () { yield* frames; })(), ac.signal);
    } catch (e) {
      console.warn('[voice] 안내 말을 틀지 못했다', errorKind(e));
    } finally {
      this.phrasePlaying = null;
    }
  }

  private resetSilence(): void {
    this.silentSamples = 0;
    this.prompted = false;
  }

  private countSilence(samples: number): void {
    if (this.speaking || this.reply || this.phrasePlaying || this.draft?.pending) return;
    this.silentSamples += samples;
    const ms = this.silentSamples / 16;
    if (ms >= TIMING.endSilenceMs) {
      this.silentSamples = 0;
      this.io.end('silence');
    } else if (ms >= TIMING.listeningSilenceMs && !this.prompted) {
      this.prompted = true;
      const silent = this.silentSamples;
      // `say` 는 침묵 셈을 비우므로, 이 안내만은 셈을 이어 간다.
      void this.say(PHRASES.listening).then(() => {
        if (this.speaking) return;
        this.silentSamples = silent;
        this.prompted = true;
      });
    }
  }

  private onSegment(e: SegmentEvent): void {
    if (e.type === 'start') return this.onStart();
    if (e.type === 'voice') return this.onVoice(e.voicedMs);
    this.onEnd(e.audio, e.voicedMs);
  }

  private onStart(): void {
    this.speaking = true;
    this.voiced = false;
    this.resetSilence();
    const overPickle = !!this.reply?.sounded || !!this.phrasePlaying;
    const prior = this.draft;
    if (prior && !prior.saved && this.io.clock.now() - prior.endedAt <= TIMING.appendMs) {
      if (this.reply?.draft === prior) this.discard();
      prior.speaking = true;
      this.segment = prior;
      return;
    }
    this.segment = { parts: [], speaking: true, pending: 0, endedAt: 0, saved: false, overPickle, unheard: false };
  }

  private onVoice(voicedMs: number): void {
    if (voicedMs <= TIMING.bargeInMs || this.voiced) return;
    this.voiced = true;
    this.phrasePlaying?.abort();
    const reply = this.reply;
    if (reply && reply.draft !== this.segment) {
      reply.paused = true;
      reply.playing?.abort();
    }
  }

  private onEnd(audio: Int16Array, voicedMs: number): void {
    const draft = this.segment!;
    this.segment = null;
    this.speaking = false;
    draft.speaking = false;
    draft.endedAt = this.io.clock.now();
    // 피클이 말할 때의 짧은 소리(맞장구)는 말로 치지 않는다.
    if (draft.overPickle && voicedMs <= TIMING.bargeInMs) return this.carryOn();
    if (voicedMs < TIMING.minVoicedMs) return this.ignore(draft);
    draft.pending += 1;
    this.draft = draft;
    this.io.transcribe(audio).then(
      (text) => {
        draft.pending -= 1;
        const heard = text?.trim() ?? '';
        const speaking = [...(this.reply?.saying ?? []), this.phraseText];
        const echo = draft.overPickle && isEcho(heard, speaking);
        if (heard && !echo) draft.parts.push(heard);
        if (text !== null && !heard) draft.unheard = true;
        if (draft.speaking || draft.pending || this.stopped) return;
        this.decide(draft);
      },
      (e) => {
        console.warn('[voice] 인식 실패', errorKind(e));
        this.io.end('voice_unavailable', PHRASES.unavailable);
      },
    );
  }

  /** 끼어든 것이 말이 아니었다. */
  private carryOn(): void {
    const reply = this.reply;
    if (!reply?.paused) return;
    reply.paused = false;
    reply.resume();
  }

  /** 소음이었다. 앞말에 이어 붙이던 참이면 앞말로 답한다. */
  private ignore(draft: Draft): void {
    if ((draft.parts.length || draft.unheard) && !draft.pending && !this.stopped) return this.decide(draft);
    this.carryOn();
  }

  private decide(draft: Draft): void {
    const text = draft.parts.join(' ');
    if (!text) {
      if (this.draft === draft) this.draft = null;
      if (this.reply) return this.carryOn();
      if (!draft.unheard) return;
      this.empties += 1;
      if (this.empties >= 2) {
        this.empties = 0;
        void this.say(PHRASES.cantHear);
      }
      return;
    }
    this.empties = 0;
    this.discard();
    this.draft = draft;
    this.answer(draft, text);
  }

  private confirm(reply: Reply, text: string): void {
    if (reply.draft.saved) return;
    reply.draft.saved = true;
    this.turns = Math.max(this.turns, reply.n);
    const saved = this.writes.then(() => this.io.saveUser(reply.n, text));
    this.writes = saved.catch((e) => console.error('[voice] 받아 적은 글 저장 실패', errorKind(e)));
    reply.confirm(saved);
  }

  /** 하던 답을 버린다. 소리를 냈으면 들려준 데까지 남는다. */
  private discard(): void {
    const reply = this.reply;
    if (!reply) return;
    this.reply = null;
    reply.discarded = true;
    for (const cancel of reply.cancel) cancel();
    // 첫 소리를 냈거나 기다림이 끝난 말은 남고, 아니면 다음 말에 이어 붙는다(그때는 `saved` 가 거짓이다).
    if (this.stopped || (this.segment !== reply.draft && this.io.clock.now() - reply.draft.endedAt > TIMING.appendMs)) this.confirm(reply, reply.draft.parts.join(' '));
    reply.turn.abort();
    reply.playing?.abort();
    reply.reject(new Error('aborted'));
    reply.queue.close();
    reply.resume();
  }

  private answer(draft: Draft, text: string): void {
    let confirm!: Reply['confirm'];
    let reject!: Reply['reject'];
    const confirmed = new Promise<string>((res, rej) => {
      confirm = res;
      reject = rej;
    });
    confirmed.catch(() => {});
    // 같은 말을 이어 붙여 다시 답하면 번호는 그대로다.
    const n = this.turns + 1;
    const reply: Reply = { draft, n, turn: new AbortController(), queue: new Queue(), playing: null, paused: false, resume: () => {}, discarded: false, sounded: false, heard: [], saying: [], cancel: [], hangUp: false, confirm, reject };
    this.reply = reply;
    const wait = Math.max(0, draft.endedAt + TIMING.appendMs - this.io.clock.now());
    reply.cancel.push(
      this.io.clock.after(wait, () => {
        if (!draft.speaking) this.confirm(reply, text);
      }),
    );
    void this.produce(reply, text, confirmed);
    this.lane = this.lane.then(() => this.perform(reply, text)).catch((e) => console.error('[voice] 답 말하기 실패', errorKind(e)));
  }

  /** 모델 출력은 재생과 따로 끝까지 받는다(채팅 잠금을 빨리 놓게). */
  private async produce(reply: Reply, text: string, confirmed: Promise<string>): Promise<void> {
    const sentences = new SentenceBuffer();
    let first = true;
    const stall = this.io.clock.after(TIMING.stallMs, () => {
      this.stalls += 1;
      reply.turn.abort();
      if (this.stalls >= 2) return this.io.end('model_stall', PHRASES.sorry);
      reply.queue.push(PHRASES.sorry);
      reply.queue.close();
    });
    reply.cancel.push(stall);
    const push = (list: string[]) => {
      if (!list.length || reply.turn.signal.aborted) return;
      if (first) {
        first = false;
        this.stalls = 0;
        stall();
      }
      for (const s of list) reply.queue.push(s);
    };
    try {
      for await (const chunk of this.io.turn({ text, signal: reply.turn.signal, confirmed, hangUp: () => void (reply.hangUp = true), keepOnly: (only) => void (reply.only = only), clean: () => void (reply.clean = true) })) push(sentences.push(chunk));
      push(sentences.flush());
    } catch (e) {
      if (reply.turn.signal.aborted) return;
      console.warn('[voice] 통화 차례 실패', errorKind(e));
      reply.queue.push(PHRASES.sorry);
    }
    if (reply.turn.signal.aborted) return;
    stall();
    reply.queue.close();
  }

  private async perform(reply: Reply, text: string): Promise<void> {
    let next = reply.queue.next();
    let cancelFiller = () => {};
    const late = new Promise<'late'>((resolve) => (cancelFiller = this.io.clock.after(TIMING.fillerMs, () => resolve('late'))));
    if ((await Promise.race([next, late])) === 'late' && !reply.discarded && !reply.paused) {
      reply.playing = new AbortController();
      const frames = await this.io.phrase(PHRASES.filler).catch(() => []);
      await this.io.play((async function* () { yield* frames; })(), reply.playing.signal);
    }
    cancelFiller();
    for (;;) {
      const sentence = await next;
      if (sentence === null || reply.discarded) break;
      reply.saying = [...reply.saying.slice(-1), sentence];
      const played = await this.speak(reply, sentence, text);
      if (played === null) break;
      reply.heard.push(played.text);
      if (played.cut) break;
      next = reply.queue.next();
    }
    const cut = reply.discarded;
    const heard = reply.heard.filter(Boolean).join(' ');
    if (reply.sounded && heard) {
      const saved = this.writes.then(() => this.io.saveReply(reply.n, reply.only ?? heard, cut, reply.clean === true));
      this.writes = saved.catch((e) => console.error('[voice] 답 저장 실패', errorKind(e)));
    }
    if (this.reply === reply) {
      // 소리 없이 끝난 답도 말은 남긴다.
      this.confirm(reply, text);
      for (const cancel of reply.cancel) cancel();
      this.reply = null;
    }
    this.resetSilence();
    if (reply.hangUp && !reply.discarded) this.io.end('user');
  }

  /** 문장 하나를 낸다. 끼어들었다가 말이 아니었으면 그 문장부터 다시 낸다. 버려졌고 낸 것이 없으면 null. */
  private async speak(reply: Reply, sentence: string, text: string): Promise<{ text: string; cut: boolean } | null> {
    for (;;) {
      while (reply.paused && !reply.discarded) await new Promise<void>((resolve) => (reply.resume = resolve));
      if (reply.discarded) return null;
      const ac = new AbortController();
      reply.playing = ac;
      const synth = this.io.synth(sentence, ac.signal);
      const onSound = () => {
        if (reply.sounded) return;
        reply.sounded = true;
        this.confirm(reply, text);
      };
      let played: number;
      try {
        played = await this.io.play(
          (async function* () {
            try {
              for await (const frame of synth) {
                onSound();
                yield frame;
              }
            } catch (e) {
              if (!ac.signal.aborted) throw new TtsError((e as Error).message);
            }
          })(),
          ac.signal,
        );
      } catch (e) {
        if (!(e instanceof TtsError)) throw e;
        console.warn('[voice] 합성 실패', errorKind(e));
        this.io.end('voice_unavailable', PHRASES.unavailable);
        return null;
      }
      if (!ac.signal.aborted) return { text: sentence, cut: false };
      if (reply.discarded) return { text: heardPart(sentence, played), cut: true };
    }
  }
}
