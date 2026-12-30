// 화면 도구의 판정과 실행(명세 10 §6). 창을 누가 쓰는지, 대상 창, 승인을 기다리는 동작을 PC 가 갖는다.
import { createHash, randomUUID } from 'node:crypto';
import { appId, canonicalJson, type AppGrantCard, type AskReason, type JudgeQuery, type PcCall, type ScreenActCard, type ScreenCard, type ScreenKey, type Verdict } from '@pickle/pc-protocol';
import type { Execute, PcExecution, PcScreenHost } from '@pickle/pc-protocol/agent';
import { resolveTarget, type Lookup } from '../policy/judge.js';
import type { PolicyPlaces } from '../policy/rules.js';
import { checkInput, confirmsDialog, dialogPath, fileDialog, forbiddenKind, identityOf, judgeDialog, judgeWindow } from '../policy/screen.js';
import { actReasons, actTarget, type ScreenAct } from '../policy/screenAct.js';
import { blocked } from '../policy/winPath.js';
import { holdAct, performAct, type HeldAct } from './act.js';
import { CaptureRefused, InputRefused, type ScreenDriver, type ScreenInput, type ScreenPoint, type ScreenReader, type ScreenShot, type ScreenWindow } from './driver.js';
import type { AppGrants } from './grants.js';
import { captureWindow, readWindow, renderTree } from './read.js';
import type { AgentState } from '../state/agentState.js';
import type { PopupScreen, ScreenSettings } from './settings.js';
import type { TypedMemory } from './typed.js';

/** 화면의 주인 작업을 놓아 주는 시간. */
const OWNER_MS = 24 * 60 * 60 * 1000;

export interface ScreenServiceOptions {
  screen: ScreenReader & ScreenInput & Partial<Pick<ScreenDriver, 'watch'>>;
  grants: AppGrants;
  typed: TypedMemory;
  settings: ScreenSettings;
  state: Pick<AgentState, 'recordSaved'>;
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
/** PC 가 1시간에 만드는 창 그림의 한도(명세 10 §5). */
const SHOTS_PER_HOUR = 120;
const HOUR_MS = 60 * 60 * 1000;
const INPUT_TOOLS = ['screen_press', 'screen_type', 'screen_key', 'screen_click', 'screen_scroll'];
const NO_SHOT = '그 그림 번호나 좌표가 맞지 않아요. screen_capture 를 다시 불러 주세요.';

export type ScreenSignal = 'screen_idle' | 'screen_locked' | 'screen_stopped';

const paused = (why: 'user' | 'locked', typed?: number): Ran => ({ ok: false, output: { text: '' }, paused: { why, ...(typed === undefined ? {} : { typed }) } });

const OFF = 'PC 에서 화면 다루기를 껐어요. PC 의 확장 팝업에서만 다시 켤 수 있어요.';
const NO_TARGET = 'screen_use 로 다룰 창을 먼저 골라 주세요.';
const GONE = '그 창이 없거나 허락이 달라졌어요. screen_windows 로 다시 확인해 주세요.';

interface Shot {
  id: number;
  window: number;
  width: number;
  height: number;
  left: number;
  top: number;
  scale: number;
}

/** 그림 좌표를 화면 좌표로. 마지막 그림의 번호와 그 안의 점만. */
function pointIn(shot: Shot | undefined, window: number, { capture, x, y }: PcCall['input']): ScreenPoint | null {
  if (!shot || shot.window !== window || capture !== `c${shot.id}`) return null;
  const [column, row] = [Number(x), Number(y)];
  if (column >= shot.width || row >= shot.height) return null;
  return { x: shot.left + Math.floor(column / shot.scale), y: shot.top + Math.floor(row / shot.scale), capture: shot.id };
}

function toAct({ tool, input }: Pick<PcCall, 'tool' | 'input'>, point: ScreenPoint | null): ScreenAct | null {
  const effect = input.effect as ScreenAct['effect'];
  if (tool === 'screen_press') return { do: 'press', ref: String(input.ref), effect };
  if (tool === 'screen_type') return { do: 'type', ref: String(input.ref), text: String(input.text), mode: input.mode as 'insert' | 'replace', effect };
  if (tool === 'screen_click') return point && { do: 'click', ...point, count: input.count === 2 ? 2 : 1, effect };
  return tool === 'screen_key' ? { do: 'key', key: input.key as ScreenKey, effect } : null;
}

export class ScreenService {
  private owner: { taskId: string; at: number } | null = null;
  private readonly targets = new Map<string, Target>();
  private readonly asked = new Map<string, Asked>();
  /** 작업이 마지막으로 본 그림. */
  private readonly shots = new Map<string, Shot>();
  private captured: number[] = [];
  private readonly now: () => number;
  private inputAt = -Infinity;
  private locked = false;
  private quiet: ReturnType<typeof setTimeout> | null = null;
  /** 멈춰서 답한 작업과, 서버에 알린 것. 다시 접속하면 다시 알린다. */
  private readonly waiting = new Map<string, ScreenSignal | null>();
  private readonly stopped = new Set<string>();
  /** 판정 때 멈춰 있던 요청. 판정 없이 지나갔으니 실행 때 조용해졌어도 하지 않는다. */
  private readonly deferred = new Map<string, 'user' | 'locked'>();
  /** 서버가 이 사용자에게 화면 다루기를 준다고 했다. 팝업에 보일지만 정한다. */
  private offered = false;
  private changed: () => void = () => {};
  private hinting = false;
  private readonly listeners = new Set<(signal: ScreenSignal, taskId: string) => void>();

  constructor(private readonly o: ScreenServiceOptions) {
    this.now = o.now ?? Date.now;
    o.screen.watch?.((event) => {
      if (event.type === 'userInput') return this.touched();
      if (event.type === 'stopPressed') return this.stop();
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
      this.hint(false);
      for (const taskId of this.waiting.keys()) if (!this.stopped.has(taskId)) this.signal('screen_idle', taskId);
    }, QUIET_MS);
    this.quiet.unref?.();
  }

  /** 띠에 「손을 떼면 이어 해요」를 보이거나 되돌린다. */
  private hint(waiting: boolean): void {
    if (waiting === this.hinting) return;
    const target = this.owner && this.targets.get(this.owner.taskId);
    if (!target) return;
    this.hinting = waiting;
    this.o.screen.banner(target.program, waiting);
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

  private get on(): boolean {
    return this.o.settings.read().on;
  }

  /** 팝업에 보일 것. 화면 다루기를 받은 적이 없는 PC 에는 없다. */
  popup(): PopupScreen | undefined {
    const { on, recent } = this.o.settings.read();
    const grants = this.o.grants.list().length;
    if (!this.offered && on && !grants && !recent.length) return undefined;
    return { on, grants, recent: recent.map(({ name, at }) => ({ name, at })) };
  }

  /** 확장 팝업만 부른다. 끄면 화면 요청을 모두 막는다. */
  setOn(on: boolean): void {
    this.o.settings.setOn(on);
    if (!on) {
      this.stop();
      this.drop();
    }
    this.changed();
  }

  /** 확장 팝업의 「허락 모두 지우기」. */
  clearGrants(): void {
    this.o.grants.clear();
    this.drop();
    this.changed();
  }

  onChange(listener: () => void): void {
    this.changed = listener;
  }

  /** 고른 창과 기다리던 동작을 버린다. */
  private drop(): void {
    this.owner = null;
    this.targets.clear();
    this.shots.clear();
    this.asked.clear();
    this.deferred.clear();
    this.hinting = false;
    this.o.screen.banner(null);
  }

  /** 지금 멈춰야 하는 까닭. 읽기는 사용자가 쓰는 중에도 한다. */
  private halt(tool: string): 'user' | 'locked' | null {
    if (this.locked) return 'locked';
    return INPUT_TOOLS.includes(tool) && this.now() - this.inputAt < QUIET_MS ? 'user' : null;
  }

  /** 서버의 「다루는 프로그램」이 부른다. */
  readonly host: PcScreenHost = {
    // 서버가 화면 다루기를 준 사용자에게만 부른다.
    available: () => {
      this.offered = true;
      this.changed();
      return this.o.screen.windows().then(() => true, () => false);
    },
    // 꺼 두면 다루는 프로그램이 없다. 허락은 남아 다시 켜면 보인다.
    apps: () => (this.on ? this.o.grants.list() : []),
    revoke: (id) => {
      this.o.grants.revoke(id);
      this.changed();
    },
    subscribe: (listener) => {
      this.listeners.add(listener);
      for (const [taskId, signal] of this.waiting) if (signal) listener(signal, taskId);
      return () => void this.listeners.delete(listener);
    },
  };

  release(taskId: string): void {
    if (this.owner?.taskId === taskId) this.owner = null;
    this.targets.delete(taskId);
    this.shots.delete(taskId);
    if (!this.targets.size) {
      this.hinting = false;
      this.o.screen.banner(null);
    }
    this.waiting.delete(taskId);
    for (const map of [this.asked, this.deferred]) for (const key of map.keys()) if (key.startsWith(`${taskId}:`)) map.delete(key);
  }

  async judge(query: JudgeQuery): Promise<Verdict> {
    const { taskId, tool } = query;
    if (!this.on) return blocked('screen_forbidden', OFF);
    if (this.stopped.has(taskId)) return blocked('screen_forbidden', 'PC 에서 멈췄어요. 더 다루지 않아요.');
    // 멈출 때는 카드를 열지 않는다. 실행이 `paused` 로 답한다.
    const halted = this.halt(tool);
    if (halted) return this.defer(query, halted);
    this.deferred.delete(keyOf(query));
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
    const point = pointIn(this.shots.get(taskId), window.id, query.input);
    if (query.input.capture !== undefined && !point) return blocked('screen_forbidden', NO_SHOT);
    // 굴리기는 무엇을 보내거나 지우지 않아 묻지 않는다.
    if (tool === 'screen_scroll') return fileDialog(window, await this.o.screen.tree(window.id)) ? blocked('screen_forbidden', '파일 대화상자에서는 굴리지 않아요.') : { kind: 'run' };
    const act = toAct(query, point);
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
      if (error instanceof InputRefused) return this.defer(query, error.why === 'user' ? 'user' : 'locked');
      throw error;
    }
    // 좌표 누르기는 그 아래 자리를 이름으로 누르는 것과 같은 제한을 받는다.
    const under = act.do === 'click' ? actTarget(act, elements) : undefined;
    const input = act.do === 'click' ? (under ? { do: 'press' as const, ref: under.ref } : null) : act.do === 'key' ? null : act;
    if (input) {
      const allowed = checkInput(input, window, elements);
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

  private defer(query: JudgeQuery, why: 'user' | 'locked'): Verdict {
    this.deferred.set(keyOf(query), why);
    return { kind: 'run' };
  }

  readonly execute: Execute = async (call, { approvedScreen, tainted }) => {
    let ran: Ran;
    this.waiting.delete(call.taskId);
    const key = keyOf(call);
    const why = this.deferred.get(key) ?? this.halt(call.tool);
    this.deferred.delete(key);
    try {
      ran = !this.on ? fail(OFF) : why ? paused(why) : await this.run(call, approvedScreen, tainted);
    } catch (error) {
      if (!(error instanceof InputRefused || error instanceof CaptureRefused)) throw error;
      ran = error instanceof InputRefused && (error.why === 'user' || error.why === 'locked') ? paused(error.why) : fail(error.message);
    }
    if (ran.paused) {
      this.waiting.set(call.taskId, null);
      if (ran.paused.why === 'user') {
        this.hint(true);
        this.settle();
      }
    } else this.hint(false);
    const { read, glanced, ...done } = ran;
    // 서버의 명령 기록은 프로그램 이름만 남긴다(§12).
    const used = call.tool === 'screen_windows' ? undefined : this.targets.get(call.taskId);
    const program = used?.program;
    if (used && ran.ok) {
      this.o.settings.note({ appId: used.appId, name: used.program, at: this.now() });
      this.changed();
    }
    if (program) done.output = { ...done.output, program };
    // 창의 글은 바깥 글이고 PC 에서 읽은 것이다(§8). 창 제목 목록은 탭 제목처럼 그 일만 켠다.
    return { ...done, ...(read ? { tainted: true, pcRead: true } : glanced ? { tainted: true, read: false } : {}) };
  };

  private async run(call: PcCall, approved: ScreenCard | undefined, tainted: boolean): Promise<Ran> {
    const { taskId, tool, input } = call;
    if (tool === 'screen_windows') return this.list();
    if (tool === 'screen_use') return this.use(taskId, Number(input.window), approved?.kind === 'app-grant' ? approved : undefined);
    const target = this.targets.get(taskId);
    const window = target && (await this.granted(target));
    if (!target || !window) return fail(NO_TARGET);
    if (tool === 'screen_read') return { ok: true, output: { text: await this.tree(window.id) }, read: true };
    if (tool === 'screen_capture') {
      const shot = await this.shoot(window.id);
      const { id, width, height, left, top, scale } = shot;
      this.shots.set(taskId, { id, window: window.id, width, height, left, top, scale });
      return { ok: true, output: { text: `창 그림 ${width}×${height} (번호 c${id})`, image: { mime: shot.mediaType, data: shot.data.toString('base64') } }, read: true };
    }
    const point = pointIn(this.shots.get(taskId), window.id, input);
    if (input.capture !== undefined && !point) return fail(NO_SHOT);
    if (tool === 'screen_scroll') {
      await this.o.screen.scroll(window.id, point ?? { ref: String(input.ref) }, Number(input.amount));
      return this.after(target, true, '굴렸어요.');
    }
    const act = toAct(call, point);
    if (!act) return fail('이 PC 프로그램은 아직 할 수 없는 일이에요.');
    // 적기는 도중에 실패해도 창에 글이 남을 수 있어 하기 전에 기억한다.
    if (act.do === 'type') this.o.typed.note(target.appId);
    // 확정한 뒤에는 대화상자가 없어 하기 전에 적는다.
    if (tainted) await this.noteSaved(window, act);
    return approved?.kind === 'screen-act' ? this.performApproved(call, target, act) : this.perform(window.id, target, act);
  }

  private async noteSaved(window: ScreenWindow, act: ScreenAct): Promise<void> {
    if (act.do !== 'press' && act.do !== 'key') return;
    const elements = await this.o.screen.tree(window.id);
    const dialog = fileDialog(window, elements);
    if (dialog?.mode !== 'save' || !confirmsDialog(dialog, act, elements)) return;
    const path = dialogPath(dialog.name.value ?? '');
    if (!path) return;
    const found = await resolveTarget(path, this.o.places, this.o.lookup);
    if (found.kind === 'target') this.o.state.recordSaved(found.facts.real);
  }

  private async performApproved(call: PcCall, target: Target, act: ScreenAct): Promise<Ran> {
    const key = keyOf(call);
    const waiting = this.asked.get(key);
    this.asked.delete(key);
    if (!waiting) return fail('화면이 바뀌었어요. 다시 읽어 주세요.');
    const performed = await performAct(this.o.screen, waiting.held, () => this.on);
    if (performed.kind === 'off' || !this.on) return fail(OFF);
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
    if (act.do === 'click') await this.o.screen.click(window, act, act.count);
    else await this.o.screen.key(window, act.key);
    return this.report(target, act, undefined);
  }

  private async report(target: Target, act: ScreenAct, result: unknown): Promise<Ran> {
    let ok = true;
    let done = '눌렀어요.';
    if (act.do === 'type') {
      const { typed, stopped } = result as { typed: number; stopped?: string };
      if (stopped === 'user' || stopped === 'locked') return paused(stopped, typed);
      ok = !stopped;
      done = stopped ? `${typed}자까지 적고 멈췄어요.` : '적었어요.';
    } else if (result === 'unknown') done = '눌렀지만 결과를 몰라요. 다시 누르지 말고 화면을 확인해 주세요.';
    return this.after(target, ok, done);
  }

  private async after(target: Target, ok: boolean, done: string): Promise<Ran> {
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
    this.hinting = false;
    this.o.screen.banner(window.program.name);
    return { ok: true, output: { text: `${window.program.name} 창을 대상으로 삼았어요. screen_read 로 읽어 주세요.` }, glanced: true };
  }

  private async hold(key: string, target: Target, act: ScreenAct, reasons: AskReason[]): Promise<Asked> {
    const held = await holdAct(this.o.screen, target.window, act, target.appId);
    const shot = await this.shoot(target.window).catch((error: unknown) => {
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

  private async shoot(window: number): Promise<ScreenShot> {
    this.captured = this.captured.filter((at) => this.now() - at < HOUR_MS);
    if (this.captured.length >= SHOTS_PER_HOUR) throw new CaptureRefused('limit');
    this.captured.push(this.now());
    return captureWindow(this.o.screen, window);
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
