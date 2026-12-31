import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PairConfirmRequest, PairLookupResponse } from './api.js';
import { appGrantMessage, screenActMessage } from './screen.js';
import { connectPc, startPairing, type Pairing, type PcLink, type PcScreenHost, type Registration } from './client.js';
import type { PcDirectory, PcReply, PcSummary } from './directory.js';
import type { Judge, PcLevel } from './judgment.js';
import type { PcApproval, PcAsk, PcCall } from './messages.js';
import { PcRuntime, type Execute } from './runtime.js';
import { secretInputs } from './tools.js';
import { approvalMessage, capMessage, inputHash, pairCodeHash, pairMac, pairPcMacMessage, pairPhoneMacMessage, publicKeyText, sameMac, signByPhone, type SignedCap } from './signing.js';

export const FAKE_FOLDER = 'C:\\Users\\fake\\피클';

/**
 * 판정 코드(`pc/agent`)를 끼우기 전의 거친 대역: 웹은 바로, 읽기는 「매번」과 오염 뒤에만, 나머지는 늘 묻는다.
 * 판정 표를 시험할 때는 실제 판정을 `judge` 로 넘긴다.
 */
export const fakeJudge: Judge = ({ tool, level, tainted: outside, released }) => {
  const tainted = outside && !released;
  if (tool.startsWith('browser_')) return { kind: 'run' };
  const reads = ['pc_list', 'pc_read', 'pc_search', 'pc_info', 'pc_send_file'].includes(tool);
  if (reads && level !== 'ask_always' && !tainted) return { kind: 'run' };
  return { kind: 'ask', reasons: [tainted ? 'tainted' : tool === 'pc_delete' ? 'delete' : 'level'], folder: FAKE_FOLDER };
};

export const fakeExecute: Execute = async (call) => ({
  ok: true,
  output: { text: call.tool === 'pc_run' ? `가짜 PC 에서 실행: ${String(call.input.command)}` : `가짜 PC 의 ${call.tool}` },
});

/** 리뷰용 실행: `sleep <초>` 는 그만큼 걸리고(「멈추기」로 끊긴다), `exit <코드>` 는 그 코드로 실패한다. 나머지는 `fakeExecute` 다. */
export const reviewExecute: Execute = async (call, context) => {
  const command = call.tool === 'pc_run' ? String(call.input.command).trim() : '';
  const code = Number(/^exit (\d+)$/.exec(command)?.[1] ?? 0);
  if (code) return { ok: false, output: { text: `가짜 PC 에서 실패: ${command}`, exitCode: code } };
  const seconds = Number(/^sleep (\d+)$/.exec(command)?.[1] ?? 0);
  // 서버가 기다리는 시간(기본 120초)보다 짧게 둔다.
  if (seconds) await sleep(Math.min(seconds, 100) * 1000, undefined, { signal: context.signal }).catch(() => {});
  return fakeExecute(call, context);
};

/** 앱 쪽: 폰 열쇠로 등록을 승인하고 명령과 상한에 서명한다. */
export class FakePhone {
  /** 옛 앱처럼 서명하는 시험이 쓴다. */
  readonly privateKey: KeyObject;
  readonly publicKey: string;
  private serial = 0;

  constructor(readonly displayName = '시험 사용자', private readonly now: () => number = Date.now) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    this.privateKey = pair.privateKey;
    this.publicKey = publicKeyText(pair.publicKey);
  }

  cap(pcId: string, userId: string, level: PcLevel = 'ask_always'): SignedCap {
    const cap = { pcId, userId, level, serial: ++this.serial, issuedAt: this.now() };
    return { cap, signature: signByPhone(this.privateKey, capMessage(cap)) };
  }

  /** `POST /v1/pcs/pair/confirm` 의 몸. PC 의 증명이 코드와 맞지 않으면 던진다. */
  confirm(code: string, found: PairLookupResponse, name: string, level: PcLevel = 'ask_always'): PairConfirmRequest {
    const { pcId, pcPublicKey, pcMac, userId } = found;
    if (!sameMac(pcMac, pairMac(code, pairPcMacMessage(pcPublicKey)))) throw new Error('PC 의 증명이 맞지 않는다');
    const phoneMac = pairMac(code, pairPhoneMacMessage({ pcId, pcPublicKey, phonePublicKey: this.publicKey, userId, displayName: this.displayName }));
    return { pcId, codeHash: pairCodeHash(code), name, displayName: this.displayName, phonePublicKey: this.publicKey, phoneMac, cap: this.cap(pcId, userId, level) };
  }

  /** 카드의 「실행」. */
  approve(pcId: string, call: Pick<PcCall, 'taskId' | 'seq' | 'tool' | 'input'>, ask: PcAsk): PcApproval {
    const { taskId, seq, tool, input } = call;
    const { nonce, expiresAt, folder, outside, targets, screen, reasons } = ask;
    if (screen) {
      const base = { pcId, nonce, expiresAt };
      const message = screen.kind === 'app-grant' ? appGrantMessage({ ...base, card: screen }) : screenActMessage({ ...base, card: screen, taskId, seq, tool, inputHash: inputHash(input), reasons });
      return { nonce, signature: signByPhone(this.privateKey, message) };
    }
    return { nonce, signature: signByPhone(this.privateKey, approvalMessage({ pcId, taskId, seq, tool, ...(secretInputs(input).length > 0 ? { secrets: true } : {}), inputHash: inputHash(input), folder, nonce, expiresAt, ...(outside === undefined ? {} : { outside }), ...(targets ? { targets } : {}) })) };
  }
}

export interface FakePcOptions {
  judge?: Judge;
  execute?: Execute;
  version?: string;
  now?: () => number;
  /** 있으면 화면 능력을 알리고 「다루는 프로그램」에 답한다. */
  screen?: PcScreenHost;
}

/** 진짜와 같은 프로토콜·서명 확인을 쓰고 실행만 가짜인 PC. */
export class FakePc {
  runtime: PcRuntime | null = null;
  registration: Registration | null = null;
  private link: PcLink | null = null;
  readonly version: string;

  constructor(private readonly options: FakePcOptions = {}) {
    this.version = options.version ?? '1.0.0';
  }

  /** 서버 없이 등록된 셈 친다(`FakePcDirectory` 용). */
  enroll(userId: string, phone: FakePhone, level: PcLevel = 'ask_always', pcId: string = randomUUID()): string {
    this.runtime = this.newRuntime(pcId, userId, phone.publicKey);
    this.runtime.acceptCap(phone.cap(pcId, userId, level));
    return pcId;
  }

  startPairing(baseUrl: string): Promise<Pairing> {
    return startPairing({ baseUrl, version: this.version, ...(this.options.now ? { now: this.options.now } : {}) });
  }

  /** 앱이 승인한 뒤의 등록을 저장한다. */
  register(registration: Registration): void {
    this.registration = registration;
    this.runtime = this.newRuntime(registration.pcId, registration.userId, registration.phonePublicKey);
    this.runtime.acceptCap(registration.cap);
  }

  async connect(): Promise<PcLink> {
    if (!this.registration || !this.runtime) throw new Error('등록하지 않은 PC');
    this.link = connectPc(this.registration, this.runtime, this.version, this.options.screen);
    await this.link.ready;
    return this.link;
  }

  async disconnect(): Promise<void> {
    const link = this.link;
    this.link = null;
    link?.close();
    await link?.closed;
  }

  private newRuntime(pcId: string, userId: string, phonePublicKey: string): PcRuntime {
    return new PcRuntime({
      pcId,
      userId,
      phonePublicKey,
      judge: this.options.judge ?? fakeJudge,
      execute: this.options.execute ?? fakeExecute,
      ...(this.options.now ? { now: this.options.now } : {}),
    });
  }
}

interface Entry {
  userId: string;
  pc: FakePc;
  summary: PcSummary;
}

/** api 없이 worker 가 쓰는 `PcDirectory`. */
export class FakePcDirectory implements PcDirectory {
  private readonly entries = new Map<string, Entry>();
  /** `release` 를 받은 순서. */
  readonly released: Array<{ pcId: string; taskId: string }> = [];

  add(userId: string, phone: FakePhone, { name = '거실', online = true, level = 'ask_always' as PcLevel, pc = new FakePc(), pcId = randomUUID() as string, screen = false } = {}): { pc: FakePc; pcId: string } {
    pc.enroll(userId, phone, level, pcId);
    this.entries.set(pcId, { userId, pc, summary: { id: pcId, name, online, lastSeenAt: null, version: pc.version, ...(screen ? { screen } : {}) } });
    return { pc, pcId };
  }

  setOnline(pcId: string, online: boolean): void {
    this.entries.get(pcId)!.summary.online = online;
  }

  async list(userId: string): Promise<PcSummary[]> {
    return [...this.entries.values()].filter((e) => e.userId === userId).map((e) => ({ ...e.summary }));
  }

  async send(userId: string, pcId: string, call: PcCall, { timeoutMs }: { timeoutMs: number }): Promise<PcReply> {
    const e = this.entries.get(pcId);
    if (!e || e.userId !== userId || !e.summary.online) return { status: 'offline' };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<PcReply>((resolve) => (timer = setTimeout(() => resolve({ status: 'timeout' }), timeoutMs)));
    try {
      return await Promise.race([e.pc.runtime!.handle(call), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async cancel(userId: string, pcId: string, callId: string): Promise<void> {
    const e = this.entries.get(pcId);
    if (e?.userId === userId) e.pc.runtime!.cancel(callId);
  }

  async release(userId: string, pcId: string, taskId: string): Promise<void> {
    if (this.entries.get(pcId)?.userId === userId) this.released.push({ pcId, taskId });
  }
}
