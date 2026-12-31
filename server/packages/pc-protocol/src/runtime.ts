import { randomBytes } from 'node:crypto';
import type { AskReason, Judge, PcLevel, PcTab, Verdict } from './judgment.js';
import type { PcAsk, PcCall, PcOutput, PcResult, RejectCode } from './messages.js';
import { appGrantMessage, screenActMessage, type ScreenCard } from './screen.js';
import { APPROVAL_TTL_MS, approvalMessage, capMessage, effectiveLevel, inputHash, isSignedCap, verifyByPhone, type Cap, type SignedCap } from './signing.js';
import { checkPcInput, isPcTool, isScreenTool, secretInputs, SECRET_BLOCKED_TOOLS } from './tools.js';
import { secretMasker } from './mask.js';

/** 카드에 보이고 서명에 담는 것. */
interface Held {
  folder: string;
  reasons: AskReason[];
  targets?: PcTab[];
  screen?: ScreenCard;
  preview?: string;
}

export interface PcExecution {
  ok: boolean;
  output: PcOutput;
  /** 실행하며 바깥 글을 읽었으면 true. */
  tainted?: boolean;
  /** 새로 읽은 것인가. 탭 제목·주소만 봤으면 `tainted` 와 함께 false 를 싣는다. 없으면 `tainted` 와 같다. */
  read?: boolean;
  /** 내 탭의 화면을 결과로 돌려줬으면 true(「내 탭 읽음」). */
  tabRead?: boolean;
  /** PC 파일의 목록·내용을 결과로 돌려줬으면 true. */
  pcRead?: boolean;
  /** 실행하다가 물어야 하는 것에 막혔다. 답은 `ask` 가 되고, 승인을 싣고 다시 오면 `approved` 로 `folder` 를 받는다. */
  held?: Held;
  /** 사용자가 만졌거나 PC 가 잠겨 멈췄다(화면 도구). 답은 `paused` 다. */
  paused?: { why: 'user' | 'locked'; typed?: number };
}

/** `tainted`·`pcRead` 는 서버가 말한 것과 PC 가 본 것을 합친 값이다. `approvedFor`·`approvedTargets` 는 `approved` 를 받을 때 보인 까닭과 탭. */
export type Execute = (call: PcCall, context: { signal: AbortSignal; /** 비밀 값을 넣은 일이면 있다. 글을 자르기 전에 건다. */ mask?: (text: string) => string; tainted: boolean; pcRead?: boolean; tabRead?: boolean; approved?: string; approvedFor?: AskReason[]; approvedTargets?: PcTab[]; approvedScreen?: ScreenCard }) => Promise<PcExecution>;

/** 일마다의 표시(§10). 한번 켜지면 꺼지지 않는다. PC 프로그램은 디스크에 둔다. */
export interface TaskMarks {
  tainted: boolean;
  pcRead: boolean;
  tabRead?: boolean;
  /** 이 일이 탭 제목·주소를 봤다: 새 번호가 없어도 이 일에서는 풀기 전까지 묻는다. */
  glanced?: boolean;
  /** 이 일의 바깥 글을 폰이 푼 PC. 일이 끝날 때까지 간다. */
  released?: string;
  /** 이 일의 명령에 비밀 값을 넣었다. 그 뒤의 결과는 가리고, 가릴 값을 잊었으면 PC 를 더 다루지 않는다. */
  secrets?: boolean;
}

export interface MarkStore {
  get(taskId: string): TaskMarks;
  add(taskId: string, marks: TaskMarks): void;
}

/** 폰이 푼 바깥 글(§10). PC 프로그램은 디스크에 두고, 없으면 푼 것이 없는 것으로 본다. */
export interface Release {
  pcId: string;
  /** PC 가 바깥 글을 새로 읽은 횟수. */
  reads: number;
  /** 푼 데까지: 서버의 번호와 그때의 읽은 횟수. */
  upTo?: { outside: number; reads: number };
}

export interface ReleaseStore {
  get(): Release | undefined;
  put(release: Release): void;
}

/** PC 시각보다 이만큼 넘게 앞선 바깥 글 번호(ms)는 풀지 않는다(§10). */
const OUTSIDE_AHEAD_MS = 10 * 60_000;

/** (taskId, seq)마다의 「시작·끝·결과」. PC 프로그램은 디스크에 둔다(명세 08 §13). */
export interface Journal {
  get(key: string): JournalEntry | undefined;
  put(key: string, entry: JournalEntry): void;
}

export interface JournalEntry {
  /** 도구와 입력 해시. */
  fingerprint: string;
  result?: PcResult;
}

export interface PcRuntimeOptions {
  pcId: string;
  userId: string;
  /** 등록 때 받은 폰 공개 열쇠. */
  phonePublicKey: string;
  judge: Judge;
  execute: Execute;
  now?: () => number;
  journal?: Journal;
  marks?: MarkStore;
  release?: ReleaseStore;
  /** 서버가 그 일을 풀어 주라고 했다(끝·취소·PC 기다림). 내 탭에서 뗀다. */
  onRelease?: (taskId: string) => void;
}

interface Issued {
  key: string;
  fingerprint: string;
  folder: string;
  reasons: AskReason[];
  targets?: PcTab[];
  screen?: ScreenCard;
  expiresAt: number;
  /** 물을 때의 서버 번호와 PC 가 읽은 횟수. 「실행」이 여기까지 푼다. */
  release?: { outside: number; reads: number };
}

const sites = (targets: PcTab[] = []): string => JSON.stringify(targets.map(({ tab, url }) => [tab, URL.canParse(url) ? new URL(url).origin : url]));
const moved = (asked?: PcTab[], now?: PcTab[]): boolean => sites(asked) !== sites(now);

/** 값이 짧으면 겹칠 수 있는, 꼴이 정해진 칸. */
const PROTOCOL_KEYS = new Set(['status', 'code', 'mime', 'nonce', 'why', 'kind', 'reasons']);

/** 결과의 모든 글에서 값을 가린다. 그림과 파일은 가릴 수 없어 뺀다. */
function scrub(result: PcResult, mask: (text: string) => string): PcResult {
  const walk = (v: unknown): unknown =>
    typeof v === 'string' ? mask(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, PROTOCOL_KEYS.has(k) ? x : walk(x)])) : v;
  if (result.status === 'done') {
    const output = { ...result.output };
    delete output.image;
    delete output.file;
    return { ...result, output: walk(output) as typeof output };
  }
  if (result.status === 'ask') {
    const ask = { ...result.ask };
    delete ask.previewData;
    return { ...result, ask: walk(ask) as typeof ask };
  }
  return walk(result) as PcResult;
}

/** PC 프로그램이 요청 하나를 다루는 순서: 중복 → 입력 → 판정 → 폰 서명 → 실행. 판정과 실행은 끼워 넣는다. */
export class PcRuntime {
  /** 확장 팝업에서 낮춘 PC 고정 상한. */
  fixed: PcLevel | null = null;
  cap: Cap | null = null;
  private readonly now: () => number;
  private readonly journal: Journal;
  private readonly marks: MarkStore;
  private readonly release: ReleaseStore;
  private readonly issued = new Map<string, Issued>();
  /** 화면 도구의 결과. 창의 글과 그림은 디스크에 두지 않는다(명세 10 §9). */
  private readonly screens = new Map<string, JournalEntry>();
  /** PC 앞의 사용자가 멈춘 일. */
  private readonly halted = new Set<string>();
  /** 일마다 명령에 넣은 비밀 값. 가리기에만 쓰고 메모리에만 둔다. */
  private readonly secretValues = new Map<string, Set<string>>();
  private readonly haltListeners = new Set<(taskId: string) => void>();
  private readonly running = new Map<string, { fingerprint: string; callId: string; abort: AbortController; result: Promise<PcResult> }>();

  constructor(private readonly options: PcRuntimeOptions) {
    this.now = options.now ?? Date.now;
    const memory = new Map<string, JournalEntry>();
    this.journal = options.journal ?? { get: (key) => memory.get(key), put: (key, entry) => void memory.set(key, entry) };
    const marks = new Map<string, TaskMarks>();
    this.marks = options.marks ?? { get: (id) => marks.get(id) ?? { tainted: false, pcRead: false }, add: (id, m) => void marks.set(id, { ...marks.get(id), ...m }) };
    let release: Release | undefined;
    this.release = options.release ?? { get: () => release, put: (value) => void (release = value) };
  }

  /** 폰이 이 PC 에 서명했고 번호가 커진 상한만 받는다. */
  acceptCap(signed: SignedCap): boolean {
    if (!isSignedCap(signed)) return false;
    const { cap, signature } = signed;
    if (cap.pcId !== this.options.pcId || cap.userId !== this.options.userId) return false;
    if (cap.serial <= (this.cap?.serial ?? -1) || !verifyByPhone(this.options.phonePublicKey, capMessage(cap), signature)) return false;
    this.cap = cap;
    return true;
  }

  async handle(request: PcCall): Promise<PcResult> {
    const result = await this.dispatch(request);
    // 실행 전에 나가는 답(묻기·막기)에도 앞 명령이 띄운 값이 실릴 수 있다.
    const held = this.secretValues.get(request.taskId);
    return held ? scrub(result, secretMasker([...held])) : result;
  }

  private async dispatch(request: PcCall): Promise<PcResult> {
    const seen = this.marks.get(request.taskId);
    const call = { ...request, tainted: request.tainted || seen.tainted, pcRead: !!request.pcRead || seen.pcRead };
    const marked = { tainted: call.tainted, read: false, ...(call.pcRead ? { pcRead: true } : {}) };
    if (!isPcTool(call.tool)) return { status: 'blocked', code: 'bad_input', reason: '모르는 도구예요.', ...marked };
    const wrong = checkPcInput(call.tool, call.input);
    if (wrong) return { status: 'blocked', code: 'bad_input', reason: wrong, ...marked };

    const key = `${call.taskId}:${call.seq}`;
    const hash = inputHash(call.input);
    const fingerprint = `${call.tool}:${hash}`;
    if (seen.secrets || secretInputs(call.input).length > 0) {
      const refused = this.refuseSecrets(call, !!seen.secrets);
      if (refused) return { status: 'blocked', code: 'bad_input', reason: refused, ...marked };
    }
    const mismatch = (): PcResult => ({ status: 'rejected', code: 'seq_mismatch', reason: '같은 순번에 다른 요청이 왔어요.', ...marked });

    if (this.halted.has(call.taskId)) return { status: 'rejected', code: 'stopped', reason: '멈췄어요.', ...marked };

    const live = this.running.get(key);
    if (live) return live.fingerprint === fingerprint ? live.result : mismatch();
    const past = this.screens.get(key) ?? this.journal.get(key);
    // 실행하다 물은 요청이 승인을 싣고 왔다.
    const resumed = past?.fingerprint === fingerprint && past.result?.status === 'ask' && !!call.approval;
    if (past && !resumed) {
      if (past.fingerprint !== fingerprint) return mismatch();
      if (!past.result) return { status: 'unknown', ...marked };
      return { ...past.result, ...marked, tainted: past.result.tainted || call.tainted, read: !!past.result.read, ...(past.result.pcRead ? { pcRead: true } : {}) };
    }

    const abort = new AbortController();
    const result = this.run(call, key, hash, fingerprint, resumed, abort.signal).finally(() => this.running.delete(key));
    this.running.set(key, { fingerprint, callId: call.id, abort, result });
    return result;
  }

  cancel(callId: string): void {
    for (const r of this.running.values()) if (r.callId === callId) r.abort.abort();
  }

  endTask(taskId: string): void {
    for (const key of this.screens.keys()) if (key.startsWith(`${taskId}:`)) this.screens.delete(key);
    this.options.onRelease?.(taskId);
  }

  /** 도구 사이에 멈췄다: 그 일의 남은 요청도 하지 않는다. */
  halt(taskId: string): void {
    this.halted.add(taskId);
    for (const listener of this.haltListeners) listener(taskId);
  }

  /** 멈춘 일을 듣는다. 듣기 시작하면 이미 멈춘 것부터 알린다. */
  onHalted(listener: (taskId: string) => void): () => void {
    for (const taskId of this.halted) listener(taskId);
    this.haltListeners.add(listener);
    return () => void this.haltListeners.delete(listener);
  }

  /** 확장 팝업의 「지금 멈추기」: 도는 요청을 끊고 그 일도 멈춘다. */
  stopAll(): void {
    for (const key of this.running.keys()) this.halt(key.slice(0, key.lastIndexOf(':')));
    this.cancelAll();
  }

  /** 도는 요청만 끊는다(등록을 놓을 때). */
  cancelAll(): void {
    for (const r of this.running.values()) r.abort.abort();
  }

  private async run(call: PcCall & { pcRead: boolean }, key: string, hash: string, fingerprint: string, resumed: boolean, signal: AbortSignal): Promise<PcResult> {
    const level = effectiveLevel({ cap: this.cap, fixed: this.fixed, server: call.level, now: this.now() });
    const { taskId, tool, input, tainted, pcRead } = call;
    const tabRead = !!this.marks.get(taskId).tabRead;
    const marked = { tainted, read: false, ...(pcRead ? { pcRead } : {}) };
    const released = this.isReleased(call);
    let verdict: Verdict;
    try {
      verdict = await this.options.judge({ taskId, tool, input, level, tainted, pcRead, tabRead, released, ...(call.approval ? { approving: true } : {}) });
    } catch {
      // 가르지 못하면 실행하지 않는다.
      return { status: 'blocked', code: 'bad_input', reason: '이 요청을 확인하지 못했어요.', ...marked };
    }
    if (verdict.kind === 'block') return { status: 'blocked', code: verdict.code, reason: verdict.reason, ...marked };
    const secrets = secretInputs(input);
    // 비밀 값을 넣는 명령은 판정이 「바로」여도 묻는다.
    if (secrets.length > 0 && !(verdict.kind === 'ask' && verdict.reasons.includes('secrets'))) {
      verdict = verdict.kind === 'ask' ? { ...verdict, reasons: ['secrets', ...verdict.reasons] } : { kind: 'ask', reasons: ['secrets'], folder: String(input.cwd ?? '') };
    }
    let approved: { approved: string; approvedFor: AskReason[]; approvedTargets?: PcTab[]; approvedScreen?: ScreenCard } | undefined;
    if (verdict.kind === 'ask' && !call.approval) return { status: 'ask', ask: this.issue(key, fingerprint, verdict, released ? undefined : call.outside), ...marked };
    if (resumed || verdict.kind === 'ask') {
      // 실행하다 물은 것은 판정이 아니라 물을 때의 대상과 맞춘다. PC 가 다시 켜져 잊었으면 거절한다.
      const issued = this.issued.get(call.approval!.nonce);
      const folder = !resumed && verdict.kind === 'ask' ? verdict.folder : (issued?.folder ?? '');
      const checked = this.verify(call, key, hash, fingerprint, folder);
      if ('code' in checked) return { status: 'rejected', ...checked, ...marked };
      // 물은 뒤에 사용자가 그 탭에서 다른 곳으로 갔으면 그 승인이 아니다. 닫기는 실행이 탭마다 주소를 맞춰 본다.
      if (!resumed && verdict.kind === 'ask' && tool !== 'browser_close_tabs' && moved(issued?.targets, verdict.targets)) return { status: 'rejected', code: 'unknown_nonce', reason: '물은 뒤에 대상이 달라졌어요.', ...marked };
      if (checked.release) this.grant(taskId, checked.release);
      // 다시 가른 까닭이 아니라 카드에 보인 까닭만 승인받았다.
      approved = { approved: folder, approvedFor: issued!.reasons, ...(issued!.targets ? { approvedTargets: issued!.targets } : {}), ...(issued!.screen ? { approvedScreen: issued!.screen } : {}) };
    } else if (call.approval) {
      // 함께 뜬 다른 카드가 먼저 풀어 판정이 「바로」가 됐어도, 이 카드의 「실행」은 이 일을 푼다. 실행은 「바로」 그대로다.
      const issued = this.issued.get(call.approval.nonce);
      const checked = issued && this.verify(call, key, hash, fingerprint, issued.folder);
      if (checked && !('code' in checked) && checked.release) this.grant(taskId, checked.release);
    }
    const stopped: PcResult = { status: 'rejected', code: 'stopped', reason: '멈췄어요.', ...marked };
    if (signal.aborted) return stopped;
    if (secrets.length > 0) {
      const env = call.env ?? {};
      if (!approved || secrets.some((s) => !Object.hasOwn(env, s.env) || !env[s.env]) || Object.keys(env).length !== secrets.length) return { status: 'blocked', code: 'bad_input', reason: '넣을 값이 오지 않았어요.', ...marked };
      // 실행이 도중에 죽어도 남게 먼저 적는다.
      this.marks.add(taskId, { ...this.marks.get(taskId), secrets: true });
      const held = this.secretValues.get(taskId) ?? new Set<string>();
      for (const value of Object.values(env)) held.add(value);
      this.secretValues.set(taskId, held);
    }
    const held = this.secretValues.get(taskId);
    const mask = held ? secretMasker([...held]) : undefined;
    this.record(tool, key, { fingerprint });
    let result: PcResult;
    try {
      const done = await this.options.execute(call, { signal, tainted, pcRead, tabRead, ...approved, ...(mask ? { mask } : {}) });
      const read = done.read ?? !!done.tainted;
      const glanced = !!done.tainted && !read;
      const marks = { tainted: tainted || !!done.tainted, pcRead: pcRead || !!done.pcRead, ...(done.tabRead ? { tabRead: true } : {}), ...(glanced ? { glanced } : {}) };
      this.marks.add(taskId, marks);
      // 푼 뒤에 새로 읽은 것은 다음 일에서 다시 묻는다.
      if (read) this.countRead();
      const carried = { tainted: marks.tainted, read, ...(marks.pcRead ? { pcRead: true } : {}) };
      result = done.paused
        ? { status: 'paused', ...done.paused, ...carried }
        : done.held ? { status: 'ask', ask: this.issue(key, fingerprint, done.held), ...carried } : { status: 'done', ok: done.ok, output: done.output, ...carried };
    } catch (e) {
      result = { status: 'done', ok: false, output: { text: (e as Error).message }, ...marked };
    }
    if (signal.aborted) result = stopped;
    if (mask) result = scrub(result, mask);
    this.record(tool, key, { fingerprint, result });
    return result;
  }

  private refuseSecrets({ taskId, tool, input, tainted }: PcCall, used: boolean): string | null {
    // 바깥 글이 시킨 명령일 수 있다. 값을 넣은 뒤에 읽은 글도 다음 명령에 값을 넣지 못하게 한다.
    if (secretInputs(input).length > 0 && tainted) return '바깥 글을 읽은 일에서는 비밀 값을 넣지 않아요.';
    if (!used) return null;
    if (SECRET_BLOCKED_TOOLS.has(tool)) return '비밀 값을 넣은 일에서는 화면을 캡처하거나 파일을 보내지 않아요.';
    return this.secretValues.has(taskId) ? null : 'PC 프로그램이 다시 켜져 가릴 값을 잊었어요. 이 일에서는 PC 를 더 다루지 않아요.';
  }

  private record(tool: string, key: string, entry: JournalEntry): void {
    if (!isScreenTool(tool)) return this.journal.put(key, entry);
    this.journal.put(key, { fingerprint: entry.fingerprint });
    this.screens.set(key, entry);
    // 다시 오는 요청은 최근 것뿐이다. 그림이 쌓이지 않게 한다.
    if (this.screens.size > 20) this.screens.delete(this.screens.keys().next().value!);
  }

  private released(): Release {
    const stored = this.release.get();
    return stored?.pcId === this.options.pcId ? stored : { pcId: this.options.pcId, reads: 0 };
  }

  /** 서버의 번호가 없으면(옛 서버, 전화에서 온 일) 푼 것으로 보지 않는다. */
  private isReleased({ taskId, tainted, outside }: PcCall): boolean {
    if (!tainted || outside === undefined) return false;
    const marks = this.marks.get(taskId);
    if (marks.released === this.options.pcId) return true;
    if (marks.glanced) return false;
    const { reads, upTo } = this.released();
    // 0 은 서버가 아는 바깥 글이 탭 제목·주소뿐이라는 뜻이다: PC 가 새로 읽은 것이 없으면 푼 것이다.
    if (outside === 0) return reads <= (upTo?.reads ?? 0);
    return !!upTo && !this.isAhead(upTo.outside) && outside <= upTo.outside && reads <= upTo.reads;
  }

  private isAhead(outside: number): boolean {
    return outside > this.now() + OUTSIDE_AHEAD_MS;
  }

  private grant(taskId: string, granted: { outside: number; reads: number }): void {
    const { upTo, ...now } = this.released();
    this.release.put({ ...now, upTo: { outside: Math.max(upTo?.outside ?? 0, granted.outside), reads: Math.max(upTo?.reads ?? 0, granted.reads) } });
    this.marks.add(taskId, { ...this.marks.get(taskId), released: this.options.pcId });
  }

  private countRead(): void {
    const now = this.released();
    this.release.put({ ...now, reads: now.reads + 1 });
  }

  private issue(key: string, fingerprint: string, { folder, reasons, targets, screen, preview }: Held, outside?: number): PcAsk {
    for (const [nonce, i] of this.issued) if (i.expiresAt <= this.now()) this.issued.delete(nonce);
    const nonce = randomBytes(24).toString('base64url');
    const expiresAt = this.now() + APPROVAL_TTL_MS;
    // 카드에 「바깥 글을 읽음」이 보일 때만 「실행」이 그것을 푼다.
    const release = outside !== undefined && !this.isAhead(outside) && reasons.includes('tainted') ? { outside, reads: this.released().reads } : undefined;
    this.issued.set(nonce, { key, fingerprint, folder, reasons, expiresAt, ...(targets ? { targets } : {}), ...(screen ? { screen } : {}), ...(release ? { release } : {}) });
    return { nonce, expiresAt, folder, reasons, ...(targets ? { targets } : {}), ...(release ? { outside: release.outside } : {}), ...(screen ? { screen } : {}), ...(preview ? { previewData: preview } : {}) };
  }

  /** 옛 앱은 번호 없이 서명한다: 명령은 승인하되 아무것도 풀지 않는다. */
  private verify(call: PcCall, key: string, hash: string, fingerprint: string, folder: string): { code: RejectCode; reason: string } | { release?: Issued['release'] } {
    const { nonce, signature } = call.approval!;
    const issued = this.issued.get(nonce);
    if (!issued || issued.key !== key || issued.fingerprint !== fingerprint) return { code: 'unknown_nonce', reason: '이 요청의 승인이 아니에요.' };
    // 물은 뒤에 대상이 다른 곳이 되었으면(링크 바꿔치기) 그 승인이 아니다.
    if (issued.folder !== folder) return { code: 'unknown_nonce', reason: '물은 뒤에 대상이 달라졌어요.' };
    if (this.now() >= issued.expiresAt) return { code: 'expired', reason: '승인 시간이 지났어요.' };
    if (issued.screen) {
      const card = issued.screen;
      const base = { pcId: this.options.pcId, nonce, expiresAt: issued.expiresAt };
      const message = card.kind === 'app-grant' ? appGrantMessage({ ...base, card }) : screenActMessage({ ...base, card, taskId: call.taskId, seq: call.seq, tool: call.tool, inputHash: hash, reasons: issued.reasons });
      // 옛 앱의 `approve` 서명은 화면에 받지 않는다.
      if (!verifyByPhone(this.options.phonePublicKey, message, signature)) return { code: 'bad_signature', reason: '폰의 서명이 맞지 않아요.' };
      this.issued.delete(nonce);
      return {};
    }
    const statement = { ...(secretInputs(call.input).length > 0 ? { secrets: true } : {}), pcId: this.options.pcId, taskId: call.taskId, seq: call.seq, tool: call.tool, inputHash: hash, folder: issued.folder, nonce, expiresAt: issued.expiresAt, ...(issued.targets ? { targets: issued.targets } : {}) };
    const signed = (outside?: number): boolean => verifyByPhone(this.options.phonePublicKey, approvalMessage({ ...statement, ...(outside === undefined ? {} : { outside }) }), signature);
    const release = issued.release && signed(issued.release.outside) ? issued.release : undefined;
    // 옛 앱은 탭 대상 없이 서명한다.
    if (!release && !signed()) return { code: 'bad_signature', reason: issued.targets ? '폰의 서명이 맞지 않아요. 앱을 새로 받아 주세요.' : '폰의 서명이 맞지 않아요.' };
    this.issued.delete(nonce);
    return release ? { release } : {};
  }
}
