import { randomBytes } from 'node:crypto';
import type { Judge, PcLevel } from './judgment.js';
import type { PcCall, PcOutput, PcResult, RejectCode } from './messages.js';
import { APPROVAL_TTL_MS, approvalMessage, capMessage, effectiveLevel, inputHash, isSignedCap, verifyByPhone, type Cap, type SignedCap } from './signing.js';
import { checkPcInput, isPcTool } from './tools.js';

export interface PcExecution {
  ok: boolean;
  output: PcOutput;
  /** 실행하며 바깥 글을 읽었으면 true. */
  tainted?: boolean;
}

export type Execute = (call: PcCall, context: { signal: AbortSignal }) => Promise<PcExecution>;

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
}

interface Issued {
  key: string;
  fingerprint: string;
  folder: string;
  expiresAt: number;
}

/** PC 프로그램이 요청 하나를 다루는 순서: 중복 → 입력 → 판정 → 폰 서명 → 실행. 판정과 실행은 끼워 넣는다. */
export class PcRuntime {
  /** 확장 팝업에서 낮춘 PC 고정 상한. */
  fixed: PcLevel | null = null;
  cap: Cap | null = null;
  private readonly now: () => number;
  private readonly journal: Journal;
  private readonly issued = new Map<string, Issued>();
  private readonly running = new Map<string, { fingerprint: string; callId: string; abort: AbortController; result: Promise<PcResult> }>();

  constructor(private readonly options: PcRuntimeOptions) {
    this.now = options.now ?? Date.now;
    const memory = new Map<string, JournalEntry>();
    this.journal = options.journal ?? { get: (key) => memory.get(key), put: (key, entry) => void memory.set(key, entry) };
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

  async handle(call: PcCall): Promise<PcResult> {
    if (!isPcTool(call.tool)) return { status: 'blocked', code: 'bad_input', reason: '모르는 도구예요.', tainted: call.tainted };
    const wrong = checkPcInput(call.tool, call.input);
    if (wrong) return { status: 'blocked', code: 'bad_input', reason: wrong, tainted: call.tainted };

    const key = `${call.taskId}:${call.seq}`;
    const hash = inputHash(call.input);
    const fingerprint = `${call.tool}:${hash}`;
    const reject = (code: RejectCode, reason: string): PcResult => ({ status: 'rejected', code, reason, tainted: call.tainted });
    const mismatch = () => reject('seq_mismatch', '같은 순번에 다른 요청이 왔어요.');

    const live = this.running.get(key);
    if (live) return live.fingerprint === fingerprint ? live.result : mismatch();
    const past = this.journal.get(key);
    if (past) {
      if (past.fingerprint !== fingerprint) return mismatch();
      return past.result ? { ...past.result, tainted: past.result.tainted || call.tainted } : { status: 'unknown', tainted: call.tainted };
    }

    const abort = new AbortController();
    const result = this.run(call, key, hash, fingerprint, abort.signal).finally(() => this.running.delete(key));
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

  private async run(call: PcCall, key: string, hash: string, fingerprint: string, signal: AbortSignal): Promise<PcResult> {
    const level = effectiveLevel({ cap: this.cap, fixed: this.fixed, server: call.level, now: this.now() });
    const { taskId, tool, input, tainted } = call;
    const verdict = await this.options.judge({ taskId, tool, input, level, tainted });
    if (verdict.kind === 'block') return { status: 'blocked', code: verdict.code, reason: verdict.reason, tainted };
    if (verdict.kind === 'ask') {
      if (!call.approval) {
        for (const [nonce, i] of this.issued) if (i.expiresAt <= this.now()) this.issued.delete(nonce);
        const nonce = randomBytes(24).toString('base64url');
        const expiresAt = this.now() + APPROVAL_TTL_MS;
        this.issued.set(nonce, { key, fingerprint, folder: verdict.folder, expiresAt });
        return { status: 'ask', ask: { nonce, expiresAt, folder: verdict.folder, reasons: verdict.reasons }, tainted };
      }
      const refused = this.verify(call, key, hash, fingerprint);
      if (refused) return { status: 'rejected', ...refused, tainted };
    }
    const stopped: PcResult = { status: 'rejected', code: 'stopped', reason: '멈췄어요.', tainted };
    if (signal.aborted) return stopped;
    this.journal.put(key, { fingerprint });
    let result: PcResult;
    try {
      const done = await this.options.execute(call, { signal });
      result = { status: 'done', ok: done.ok, output: done.output, tainted: tainted || !!done.tainted };
    } catch (e) {
      result = { status: 'done', ok: false, output: { text: (e as Error).message }, tainted };
    }
    if (signal.aborted) result = stopped;
    this.journal.put(key, { fingerprint, result });
    return result;
  }

  private verify(call: PcCall, key: string, hash: string, fingerprint: string): { code: RejectCode; reason: string } | null {
    const { nonce, signature } = call.approval!;
    const issued = this.issued.get(nonce);
    if (!issued || issued.key !== key || issued.fingerprint !== fingerprint) return { code: 'unknown_nonce', reason: '이 요청의 승인이 아니에요.' };
    if (this.now() >= issued.expiresAt) return { code: 'expired', reason: '승인 시간이 지났어요.' };
    const text = approvalMessage({ pcId: this.options.pcId, taskId: call.taskId, seq: call.seq, tool: call.tool, inputHash: hash, folder: issued.folder, nonce, expiresAt: issued.expiresAt });
    if (!verifyByPhone(this.options.phonePublicKey, text, signature)) return { code: 'bad_signature', reason: '폰의 서명이 맞지 않아요.' };
    this.issued.delete(nonce);
    return null;
  }
}
