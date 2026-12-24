import { randomBytes } from 'node:crypto';
import type { AskReason, Judge, PcLevel, Verdict } from './judgment.js';
import type { PcAsk, PcCall, PcOutput, PcResult, RejectCode } from './messages.js';
import { APPROVAL_TTL_MS, approvalMessage, capMessage, effectiveLevel, inputHash, isSignedCap, verifyByPhone, type Cap, type SignedCap } from './signing.js';
import { checkPcInput, isPcTool } from './tools.js';

export interface PcExecution {
  ok: boolean;
  output: PcOutput;
  /** 실행하며 바깥 글을 읽었으면 true. */
  tainted?: boolean;
  /** PC 파일의 목록·내용을 결과로 돌려줬으면 true. */
  pcRead?: boolean;
  /** 실행하다가 물어야 하는 것에 막혔다. 답은 `ask` 가 되고, 승인을 싣고 다시 오면 `approved` 로 `folder` 를 받는다. */
  held?: { folder: string; reasons: AskReason[] };
}

/** `tainted`·`pcRead` 는 서버가 말한 것과 PC 가 본 것을 합친 값이다. `approvedFor` 는 `approved` 를 받을 때 보인 까닭. */
export type Execute = (call: PcCall, context: { signal: AbortSignal; tainted: boolean; pcRead?: boolean; approved?: string; approvedFor?: AskReason[] }) => Promise<PcExecution>;

/** 일마다의 표시(§10). 한번 켜지면 꺼지지 않는다. PC 프로그램은 디스크에 둔다. */
export interface TaskMarks {
  tainted: boolean;
  pcRead: boolean;
}

export interface MarkStore {
  get(taskId: string): TaskMarks;
  add(taskId: string, marks: TaskMarks): void;
}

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
}

interface Issued {
  key: string;
  fingerprint: string;
  folder: string;
  reasons: AskReason[];
  expiresAt: number;
}

/** PC 프로그램이 요청 하나를 다루는 순서: 중복 → 입력 → 판정 → 폰 서명 → 실행. 판정과 실행은 끼워 넣는다. */
export class PcRuntime {
  /** 확장 팝업에서 낮춘 PC 고정 상한. */
  fixed: PcLevel | null = null;
  cap: Cap | null = null;
  private readonly now: () => number;
  private readonly journal: Journal;
  private readonly marks: MarkStore;
  private readonly issued = new Map<string, Issued>();
  private readonly running = new Map<string, { fingerprint: string; callId: string; abort: AbortController; result: Promise<PcResult> }>();

  constructor(private readonly options: PcRuntimeOptions) {
    this.now = options.now ?? Date.now;
    const memory = new Map<string, JournalEntry>();
    this.journal = options.journal ?? { get: (key) => memory.get(key), put: (key, entry) => void memory.set(key, entry) };
    const marks = new Map<string, TaskMarks>();
    this.marks = options.marks ?? { get: (id) => marks.get(id) ?? { tainted: false, pcRead: false }, add: (id, m) => void marks.set(id, m) };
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
    const seen = this.marks.get(request.taskId);
    const call = { ...request, tainted: request.tainted || seen.tainted, pcRead: !!request.pcRead || seen.pcRead };
    const marked = { tainted: call.tainted, ...(call.pcRead ? { pcRead: true } : {}) };
    if (!isPcTool(call.tool)) return { status: 'blocked', code: 'bad_input', reason: '모르는 도구예요.', ...marked };
    const wrong = checkPcInput(call.tool, call.input);
    if (wrong) return { status: 'blocked', code: 'bad_input', reason: wrong, ...marked };

    const key = `${call.taskId}:${call.seq}`;
    const hash = inputHash(call.input);
    const fingerprint = `${call.tool}:${hash}`;
    const mismatch = (): PcResult => ({ status: 'rejected', code: 'seq_mismatch', reason: '같은 순번에 다른 요청이 왔어요.', ...marked });

    const live = this.running.get(key);
    if (live) return live.fingerprint === fingerprint ? live.result : mismatch();
    const past = this.journal.get(key);
    // 실행하다 물은 요청이 승인을 싣고 왔다.
    const resumed = past?.fingerprint === fingerprint && past.result?.status === 'ask' && !!call.approval;
    if (past && !resumed) {
      if (past.fingerprint !== fingerprint) return mismatch();
      if (!past.result) return { status: 'unknown', ...marked };
      return { ...past.result, ...marked, tainted: past.result.tainted || call.tainted, ...(past.result.pcRead ? { pcRead: true } : {}) };
    }

    const abort = new AbortController();
    const result = this.run(call, key, hash, fingerprint, resumed, abort.signal).finally(() => this.running.delete(key));
    this.running.set(key, { fingerprint, callId: call.id, abort, result });
    return result;
  }

  cancel(callId: string): void {
    for (const r of this.running.values()) if (r.callId === callId) r.abort.abort();
  }

  /** 확장 팝업의 「지금 멈추기」. */
  cancelAll(): void {
    for (const r of this.running.values()) r.abort.abort();
  }

  private async run(call: PcCall & { pcRead: boolean }, key: string, hash: string, fingerprint: string, resumed: boolean, signal: AbortSignal): Promise<PcResult> {
    const level = effectiveLevel({ cap: this.cap, fixed: this.fixed, server: call.level, now: this.now() });
    const { taskId, tool, input, tainted, pcRead } = call;
    const marked = { tainted, ...(pcRead ? { pcRead } : {}) };
    let verdict: Verdict;
    try {
      verdict = await this.options.judge({ taskId, tool, input, level, tainted, pcRead });
    } catch {
      // 가르지 못하면 실행하지 않는다.
      return { status: 'blocked', code: 'bad_input', reason: '이 요청을 확인하지 못했어요.', ...marked };
    }
    if (verdict.kind === 'block') return { status: 'blocked', code: verdict.code, reason: verdict.reason, ...marked };
    let approved: { approved: string; approvedFor: AskReason[] } | undefined;
    if (verdict.kind === 'ask' && !call.approval) return { status: 'ask', ask: this.issue(key, fingerprint, verdict), ...marked };
    if (resumed || verdict.kind === 'ask') {
      // 실행하다 물은 것은 판정이 아니라 물을 때의 대상과 맞춘다. PC 가 다시 켜져 잊었으면 거절한다.
      const issued = this.issued.get(call.approval!.nonce);
      const folder = !resumed && verdict.kind === 'ask' ? verdict.folder : (issued?.folder ?? '');
      const refused = this.verify(call, key, hash, fingerprint, folder);
      if (refused) return { status: 'rejected', ...refused, ...marked };
      // 다시 가른 까닭이 아니라 카드에 보인 까닭만 승인받았다.
      approved = { approved: folder, approvedFor: issued!.reasons };
    }
    const stopped: PcResult = { status: 'rejected', code: 'stopped', reason: '멈췄어요.', ...marked };
    if (signal.aborted) return stopped;
    this.journal.put(key, { fingerprint });
    let result: PcResult;
    try {
      const done = await this.options.execute(call, { signal, tainted, pcRead, ...approved });
      const marks = { tainted: tainted || !!done.tainted, pcRead: pcRead || !!done.pcRead };
      this.marks.add(taskId, marks);
      const carried = { tainted: marks.tainted, ...(marks.pcRead ? { pcRead: true } : {}) };
      result = done.held ? { status: 'ask', ask: this.issue(key, fingerprint, done.held), ...carried } : { status: 'done', ok: done.ok, output: done.output, ...carried };
    } catch (e) {
      result = { status: 'done', ok: false, output: { text: (e as Error).message }, ...marked };
    }
    if (signal.aborted) result = stopped;
    this.journal.put(key, { fingerprint, result });
    return result;
  }

  private issue(key: string, fingerprint: string, { folder, reasons }: { folder: string; reasons: AskReason[] }): PcAsk {
    for (const [nonce, i] of this.issued) if (i.expiresAt <= this.now()) this.issued.delete(nonce);
    const nonce = randomBytes(24).toString('base64url');
    const expiresAt = this.now() + APPROVAL_TTL_MS;
    this.issued.set(nonce, { key, fingerprint, folder, reasons, expiresAt });
    return { nonce, expiresAt, folder, reasons };
  }

  private verify(call: PcCall, key: string, hash: string, fingerprint: string, folder: string): { code: RejectCode; reason: string } | null {
    const { nonce, signature } = call.approval!;
    const issued = this.issued.get(nonce);
    if (!issued || issued.key !== key || issued.fingerprint !== fingerprint) return { code: 'unknown_nonce', reason: '이 요청의 승인이 아니에요.' };
    // 물은 뒤에 대상이 다른 곳이 되었으면(링크 바꿔치기) 그 승인이 아니다.
    if (issued.folder !== folder) return { code: 'unknown_nonce', reason: '물은 뒤에 대상이 달라졌어요.' };
    if (this.now() >= issued.expiresAt) return { code: 'expired', reason: '승인 시간이 지났어요.' };
    const text = approvalMessage({ pcId: this.options.pcId, taskId: call.taskId, seq: call.seq, tool: call.tool, inputHash: hash, folder: issued.folder, nonce, expiresAt: issued.expiresAt });
    if (!verifyByPhone(this.options.phonePublicKey, text, signature)) return { code: 'bad_signature', reason: '폰의 서명이 맞지 않아요.' };
    this.issued.delete(nonce);
    return null;
  }
}
