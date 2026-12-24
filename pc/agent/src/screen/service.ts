// 화면 도구의 판정과 실행(명세 10 §6). 창을 누가 쓰는지, 대상 창, 승인을 기다리는 동작을 PC 가 갖는다.
import { createHash, randomUUID } from 'node:crypto';
import { appId, canonicalJson, type AppGrantCard, type AskReason, type JudgeQuery, type PcCall, type ScreenActCard, type ScreenCard, type ScreenKey, type Verdict } from '@pickle/pc-protocol';
import type { Execute, PcExecution, PcScreenHost } from '@pickle/pc-protocol/agent';
import type { Lookup } from '../policy/judge.js';
import type { PolicyPlaces } from '../policy/rules.js';
import { checkInput, fileDialog, forbiddenKind, identityOf, judgeDialog, judgeWindow } from '../policy/screen.js';
import { actReasons, type ScreenAct } from '../policy/screenAct.js';
import { blocked } from '../policy/winPath.js';
import { holdAct, performAct, type HeldAct } from './act.js';
import { CaptureRefused, InputRefused, type ScreenDriver, type ScreenInput, type ScreenReader, type ScreenShot, type ScreenWindow } from './driver.js';
import type { AppGrants } from './grants.js';
import { captureWindow, readWindow, renderTree } from './read.js';
import type { TypedMemory } from './typed.js';

/** 화면의 주인 작업을 놓아 주는 시간. */
const OWNER_MS = 24 * 60 * 60 * 1000;

export interface ScreenServiceOptions {
  screen: ScreenReader & ScreenInput & Partial<Pick<ScreenDriver, 'watch'>>;
  grants: AppGrants;
  typed: TypedMemory;
  places: PolicyPlaces;
  lookup: Lookup;
  now?: () => number;
}

interface Target {
  window: number;
  appId: string;
  program: string;
}

interface Asked {
  held: HeldAct;
  reasons: AskReason[];
  preview?: string;
}

type Ran = Pick<PcExecution, 'ok' | 'output' | 'held' | 'paused'> & { read?: boolean; glanced?: boolean };

const fail = (text: string): Ran => ({ ok: false, output: { text } });
const asVerdict = ({ held, reasons, preview }: Asked): Verdict => ({ kind: 'ask', reasons, folder: '', screen: held.card, ...(preview ? { preview } : {}) });
const keyOf = ({ taskId, tool, input }: Pick<PcCall, 'taskId' | 'tool' | 'input'>): string => `${taskId}:${tool}:${canonicalJson(input)}`;

/** 이만큼 입력이 없으면 손을 뗀 것이다(명세 10 §11). */
const QUIET_MS = 3000;

export type ScreenSignal = 'screen_idle' | 'screen_locked' | 'screen_stopped';

const paused = (why: 'user' | 'locked', typed?: number): Ran => ({ ok: false, output: { text: '' }, paused: { why, ...(typed === undefined ? {} : { typed }) } });

const NO_TARGET = 'screen_use 로 다룰 창을 먼저 골라 주세요.';
const GONE = '그 창이 없거나 허락이 달라졌어요. screen_windows 로 다시 확인해 주세요.';

function toAct({ tool, input }: Pick<PcCall, 'tool' | 'input'>): ScreenAct | null {
  const effect = input.effect as ScreenAct['effect'];
  if (tool === 'screen_press') return { do: 'press', ref: String(input.ref), effect };
  if (tool === 'screen_type') return { do: 'type', ref: String(input.ref), text: String(input.text), mode: input.mode as 'insert' | 'replace', effect };
  return tool === 'screen_key' ? { do: 'key', key: input.key as ScreenKey, effect } : null;
}

export class ScreenService {
  private owner: { taskId: string; at: number } | null = null;
  private readonly targets = new Map<string, Target>();
  private readonly asked = new Map<string, Asked>();
  private readonly now: () => number;
  private inputAt = -Infinity;
  private locked = false;
  private quiet: ReturnType<typeof setTimeout> | null = null;
  /** 멈춰서 답한 작업과, 서버에 알린 것. 다시 접속하면 다시 알린다. */
  private readonly waiting = new Map<string, ScreenSignal | null>();
  private readonly stopped = new Set<string>();
  private readonly listeners = new Set<(signal: ScreenSignal, taskId: string) => void>();

  constructor(private readonly o: ScreenServiceOptions) {
    this.now = o.now ?? Date.now;
    o.screen.watch?.((event) => {
      if (event.type === 'userInput') return this.touched();
      this.locked = !event.available;
      if (this.locked) {
        for (const held of this.asked.values()) held.held.touched();
        for (const taskId of this.waiting.keys()) this.signal('screen_locked', taskId);
      } else this.settle();
    });
  }

  private touched(): void {
    this.inputAt = this.now();
    for (const held of this.asked.values()) held.held.touched();
    this.settle();
  }

  /** 조용해지면 멈춰 있던 작업에 알린다. 잠겨 있으면 알리지 않는다. */
  private settle(): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.locked) return;
      for (const taskId of this.waiting.keys()) this.signal('screen_idle', taskId);
    }, QUIET_MS);
    this.quiet.unref?.();
  }

  private signal(signal: ScreenSignal, taskId: string): void {
    this.waiting.set(taskId, signal);
    for (const listener of this.listeners) listener(signal, taskId);
  }

  /** PC 에서 「멈추기」. 그 작업의 화면 요청을 더 받지 않는다. */
  stop(): void {
    const taskId = this.owner?.taskId;
    if (!taskId) return;
    this.stopped.add(taskId);
    this.signal('screen_stopped', taskId);
  }

  /** 지금 멈춰야 하는 까닭. 읽기는 사용자가 쓰는 중에도 한다. */
  private halt(tool: string): 'user' | 'locked' | null {
    if (this.locked) return 'locked';
    const input = tool === 'screen_press' || tool === 'screen_type' || tool === 'screen_key';
    return input && this.now() - this.inputAt < QUIET_MS ? 'user' : null;
  }

  /** 서버의 「다루는 프로그램」이 부른다. */
  readonly host: PcScreenHost = {
    available: () => this.o.screen.windows().then(() => true, () => false),
    apps: () => this.o.grants.list(),
    revoke: (id) => this.o.grants.revoke(id),
    subscribe: (listener) => {
      this.listeners.add(listener);
      for (const [taskId, signal] of this.waiting) if (signal) listener(signal, taskId);
      return () => void this.listeners.delete(listener);
    },
  };

  release(taskId: string): void {
    if (this.owner?.taskId === taskId) this.owner = null;
    this.targets.delete(taskId);
    this.waiting.delete(taskId);
    this.stopped.delete(taskId);
    for (const key of this.asked.keys()) if (key.startsWith(`${taskId}:`)) this.asked.delete(key);
  }

  async judge(query: JudgeQuery): Promise<Verdict> {
    const { taskId, tool } = query;
    if (this.stopped.has(taskId)) return blocked('screen_forbidden', 'PC 에서 멈췄어요. 더 다루지 않아요.');
    // 멈출 때는 카드를 열지 않는다. 실행이 `paused` 로 답한다.
    if (this.halt(tool)) return { kind: 'run' };
    if (tool === 'screen_windows') return { kind: 'run' };
    if (this.owner && this.owner.taskId !== taskId && this.now() - this.owner.at < OWNER_MS) return blocked('screen_forbidden', '다른 작업이 화면을 쓰고 있어요.');
    if (tool === 'screen_use') {
      const window = await this.window(Number(query.input.window));
      if (!window) return blocked('screen_forbidden', GONE);
      const found = this.judgeWindow(window);
      if (found.kind === 'block') return found;
      return found.kind === 'granted' ? { kind: 'run' } : { kind: 'ask', reasons: ['screen_app'], folder: '', screen: found.card };
    }
    const target = this.targets.get(taskId);
    if (!target) return blocked('screen_forbidden', NO_TARGET);
    const window = await this.granted(target);
    if (!window) return blocked('screen_forbidden', GONE);
    if (tool === 'screen_read' || tool === 'screen_capture') return { kind: 'run' };
    const act = toAct(query);
    // 좌표 누르기와 굴리기는 아직 없다.
    if (!act) return blocked('bad_input', '이 PC 프로그램은 아직 할 수 없는 일이에요.');

    const key = keyOf(query);
    const waiting = this.asked.get(key);
    if (query.approving && waiting) return asVerdict(waiting);
    this.asked.delete(key);
    let elements;
    try {
      elements = await this.o.screen.tree(window.id);
    } catch (error) {
      // 방금 잠겼다. 실행이 `paused` 로 답한다.
      if (error instanceof InputRefused) return { kind: 'run' };
      throw error;
    }
    if (act.do !== 'key') {
      const allowed = checkInput(act, window, elements);
      if (allowed.kind === 'takeover') return blocked('screen_forbidden', allowed.reason);
      if (allowed.kind === 'block') return allowed;
    }
    const dialog = fileDialog(window, elements);
    let reasons: AskReason[];
    if (dialog) {
      const verdict = await judgeDialog(dialog, act, elements, { places: this.o.places, lookup: this.o.lookup, query });
      if (verdict.kind !== 'ask') return verdict;
      reasons = verdict.reasons;
    } else {
      reasons = actReasons(act, window, elements, this.o.typed.recent(target.appId));
      if (!reasons.length) return { kind: 'run' };
    }
    return asVerdict(await this.hold(key, target, act, reasons));
  }

  readonly execute: Execute = async (call, { approvedScreen }) => {
    let ran: Ran;
    this.waiting.delete(call.taskId);
    const why = this.halt(call.tool);
    try {
      ran = why ? paused(why) : await this.run(call, approvedScreen);
    } catch (error) {
      if (!(error instanceof InputRefused || error instanceof CaptureRefused)) throw error;
      ran = error instanceof InputRefused && (error.why === 'user' || error.why === 'locked') ? paused(error.why) : fail(error.message);
    }
    if (ran.paused) {
      this.waiting.set(call.taskId, null);
      if (ran.paused.why === 'user') this.settle();
    }
    const { read, glanced, ...done } = ran;
    // 서버의 명령 기록은 프로그램 이름만 남긴다(§12).
    const program = call.tool === 'screen_windows' ? undefined : this.targets.get(call.taskId)?.program;
    if (program) done.output = { ...done.output, program };
    // 창의 글은 바깥 글이고 PC 에서 읽은 것이다(§8). 창 제목 목록은 탭 제목처럼 그 일만 켠다.
    return { ...done, ...(read ? { tainted: true, pcRead: true } : glanced ? { tainted: true, read: false } : {}) };
  };

  private async run(call: PcCall, approved: ScreenCard | undefined): Promise<Ran> {
    const { taskId, tool, input } = call;
    if (tool === 'screen_windows') return this.list();
    if (tool === 'screen_use') return this.use(taskId, Number(input.window), approved?.kind === 'app-grant' ? approved : undefined);
    const target = this.targets.get(taskId);
    const window = target && (await this.granted(target));
    if (!target || !window) return fail(NO_TARGET);
    if (tool === 'screen_read') return { ok: true, output: { text: await this.tree(window.id) }, read: true };
    if (tool === 'screen_capture') {
      const shot = await captureWindow(this.o.screen, window.id);
      return { ok: true, output: { text: `창 그림 ${shot.width}×${shot.height}`, image: { mime: shot.mediaType, data: shot.data.toString('base64') } }, read: true };
    }
    const act = toAct(call);
    if (!act) return fail('이 PC 프로그램은 아직 할 수 없는 일이에요.');
    return approved?.kind === 'screen-act' ? this.performApproved(call, target, act) : this.perform(window.id, target, act);
  }

  private async performApproved(call: PcCall, target: Target, act: ScreenAct): Promise<Ran> {
    const key = keyOf(call);
    const waiting = this.asked.get(key);
    this.asked.delete(key);
    if (!waiting) return fail('화면이 바뀌었어요. 다시 읽어 주세요.');
    const performed = await performAct(this.o.screen, waiting.held);
    // 물을 때와 다르면 하지 않고 지금 화면으로 다시 묻는다.
    if (performed.kind === 'changed') {
      const again = await this.hold(key, target, act, waiting.reasons);
      return { ok: false, output: { text: '' }, held: { folder: '', reasons: again.reasons, screen: again.held.card, ...(again.preview ? { preview: again.preview } : {}) } };
    }
    return this.report(target, act, performed.result);
  }

  private async perform(window: number, target: Target, act: ScreenAct): Promise<Ran> {
    if (act.do === 'press') return this.report(target, act, await this.o.screen.press(window, act.ref));
    if (act.do === 'type') return this.report(target, act, await this.o.screen.type(window, act.ref, act.text, act.mode));
    await this.o.screen.key(window, act.key);
    return this.report(target, act, undefined);
  }

  private async report(target: Target, act: ScreenAct, result: unknown): Promise<Ran> {
    let ok = true;
    let done = '눌렀어요.';
    if (act.do === 'type') {
      const { typed, stopped } = result as { typed: number; stopped?: string };
      this.o.typed.note(target.appId);
      if (stopped === 'user' || stopped === 'locked') return paused(stopped, typed);
      ok = !stopped;
      done = stopped ? `${typed}자까지 적고 멈췄어요.` : '적었어요.';
    } else if (result === 'unknown') done = '눌렀지만 결과를 몰라요. 다시 누르지 말고 화면을 확인해 주세요.';
    // 누른 뒤 창이 닫혔으면 나무가 없다.
    const tree = await this.tree(target.window).catch(() => null);
    return { ok, output: { text: tree === null ? `${done} 창이 닫혔어요.` : `${done}\n${tree}` }, read: tree !== null };
  }

  private async tree(window: number): Promise<string> {
    return renderTree(await readWindow(this.o.screen, window));
  }

  private async list(): Promise<Ran> {
    const lines = (await this.o.screen.windows()).map((window) => {
      const found = this.judgeWindow(window);
      const state = found.kind === 'granted' ? `허락함 — ${JSON.stringify(window.title)}` : found.kind === 'ask' ? '허락 필요' : found.reason;
      return `[${window.id}] ${forbiddenKind(window) ? window.program.processName : window.program.name} · ${state}`;
    });
    return { ok: true, output: { text: lines.join('\n') || '열린 창이 없어요.' }, glanced: true };
  }

  private async use(taskId: string, id: number, card: AppGrantCard | undefined): Promise<Ran> {
    if (card) this.o.grants.add(card);
    const window = await this.window(id);
    if (!window) return fail(GONE);
    const found = this.judgeWindow(window);
    // 승인받은 프로그램과 지금 창의 프로그램이 다르면 허락이 없다.
    if (found.kind !== 'granted') return fail(found.kind === 'block' ? found.reason : GONE);
    if (window.elsewhere) return fail('그 창이 다른 가상 화면에 있어요.');
    if (window.minimized) await this.o.screen.restore(window.id);
    this.targets.set(taskId, { window: window.id, appId: found.appId, program: window.program.name });
    this.owner = { taskId, at: this.now() };
    return { ok: true, output: { text: `${window.program.name} 창을 대상으로 삼았어요. screen_read 로 읽어 주세요.` }, glanced: true };
  }

  private async hold(key: string, target: Target, act: ScreenAct, reasons: AskReason[]): Promise<Asked> {
    const held = await holdAct(this.o.screen, target.window, act, target.appId);
    const shot = await captureWindow(this.o.screen, target.window).catch((error: unknown) => {
      if (error instanceof CaptureRefused) return null;
      throw error;
    });
    const preview = shot && held.mark ? this.mark(held.card, shot, held.mark) : undefined;
    const asked = { held, reasons, ...(preview ? { preview } : {}) };
    this.asked.set(key, asked);
    return asked;
  }

  /** 카드에 창 그림의 해시와 누를 곳(그림 좌표)을 싣고, 보낼 그림을 돌려준다. */
  private mark(card: ScreenActCard, shot: ScreenShot, [x, y, width, height]: [number, number, number, number]): string {
    const at = (v: number): number => Math.round(v * shot.scale);
    card.preview = { id: randomUUID(), sha256: createHash('sha256').update(shot.data).digest('base64url'), rect: [at(x - shot.left), at(y - shot.top), at(width), at(height)] };
    return shot.data.toString('base64');
  }

  private async window(id: number): Promise<ScreenWindow | undefined> {
    return (await this.o.screen.windows()).find((w) => w.id === id);
  }

  private judgeWindow(window: ScreenWindow) {
    return judgeWindow(window, { granted: (id) => this.o.grants.has(id) });
  }

  /** 대상 창이 아직 같은 프로그램이고 허락이 남아 있으면. */
  private async granted(target: Target): Promise<ScreenWindow | null> {
    const window = await this.window(target.window);
    if (!window) return null;
    const app = identityOf(window.program);
    return app && appId(app) === target.appId && this.judgeWindow(window).kind === 'granted' ? window : null;
  }
}
