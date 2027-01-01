import { isNaverSecurityPage, NAVER_SETTINGS_TEXT } from './naverSetup.js';
import { PENDING_FRAMES_NOTE } from './notes.js';
import type { PressGate } from './press.js';
import { bare, BrowserSession, BrowserToolError, PageStalledError, REFUSED_STATUS } from './browser.js';
import { DownloadFailed, type Downloaded } from './download.js';
import { writeTaskFile, type ComputerFs } from './fs.js';
import { normalizeTaskPath, PathRejected } from './paths.js';
import { receiptsIn } from './receipt.js';
import { buttonName, isComputerTool, stepLabel, type ComputerToolName } from './label.js';

/** 큰 원문(스크린샷·접근성 트리)을 두는 곳. 반환한 참조가 `task_steps.output_ref` 가 된다. */
export interface OutputStore {
  put(o: { taskId: string; seq: number; kind: 'a11y' | 'screenshot'; mime: string; data: Uint8Array }): Promise<string>;
}

export interface ToolContext {
  taskId: string;
  /** 단계 번호(`task_steps.seq`). 원문 보관 키에 쓴다. */
  seq: number;
  /** 누르기·보내기 직전의 판정. */
  gate?: PressGate;
  /** `browser_upload` 로 올릴 파일. 부르는 쪽이 허락을 받은 것만 넣는다. */
  file?: UploadFile;
}

export interface UploadFile {
  name: string;
  mime: string;
  data: Uint8Array;
}

/** 올리고 내려받는 파일 하나의 크기 한도(바이트). 올리기는 CDP 한 메시지에 실린다. */
export const MAX_TRANSFER_BYTES = 20 * 1024 * 1024;
const DOWNLOAD_DIR = '/tmp/pickle-downloads';

export interface ToolOutcome {
  ok: boolean;
  label: string;
  /** 모델에게 돌려줄 글. 길면 잘려 있다. */
  text: string;
  /** 모델에게 이미지로 돌려줄 것(스크린샷). */
  image?: { data: Uint8Array; mime: string };
  /** 큰 원문의 저장소 참조. */
  outputRef?: string;
  /** `file_write` 가 쓴 파일(결과 md 모으기용). */
  file?: { path: string; size: number };
  /** 브라우저 도구가 끝난 뒤의 페이지 주소. */
  pageUrl?: string;
  /** 누르거나 입력해 새로 나타난 주문·예약·신청 번호(「주문 번호 P-…」). */
  receipts?: string[];
  /** 보관함에 넣어 채팅에 보일 파일. `source` 는 받은 곳의 호스트다. */
  attach?: UploadFile & { source: string | null };
}

export { PENDING_FRAMES_NOTE };

/** 모델에게 한 번에 돌려주는 접근성 트리 글자 수. 넘는 부분은 저장소 참조로만 남는다. */
export const MODEL_TEXT_LIMIT = 20_000;


export interface ComputerToolsOptions {
  taskId: string;
  browser: BrowserSession;
  fs: ComputerFs;
  outputs: OutputStore;
  /** 네이버 설정 맡기기를 켠 배포: 애플리케이션 비밀번호가 보이는 화면을 도구로 열지 않는다. */
  guardNaverSecurity?: boolean;
  maxTransferBytes?: number;
  /** 내려받기를 두는 폴더(시험에서 바꾼다). */
  downloadDir?: string;
}

const REFUSED_PAGE_TEXT = '이 사이트가 접근을 막아 내용을 볼 수 없다. 막은 것을 뚫으려 하지 않는다. 다른 공개 페이지에서 찾고, 끝내 못 찾으면 end_declined 를 unable: true 로 부른 뒤 오류 번호 없이 쉬운 말로 못 찾았다고 답한다.';

class NaverSecurityPage extends Error {}

/** 컴퓨터 도구를 한 군데서 실행한다. 도구 오류는 던지지 않고 `ok:false` 로 모델에 돌려준다(모델이 고쳐 쓰게). */
export class ComputerTools {
  /** 이 작업에서 쓴 파일의 지금 내용(작업 폴더 기준 경로 → 내용). `append` 는 여기에 이어 붙여 통째로 다시 쓴다. */
  private readonly written = new Map<string, string>();

  /** 마지막 누르기·입력 전 화면에 있던 번호. 페이지를 새로 열면 비운다(주문 내역의 옛 번호를 지금 일의 것으로 읽지 않게). */
  private receiptsBefore: Set<string> | null = null;

  /** 이 작업에서 입력한 글. 버튼 이름에 섞이면 단계에 적지 않는다. */
  private readonly typed = new Set<string>();

  constructor(private readonly o: ComputerToolsOptions) {}

  private async beforeAction(): Promise<void> {
    this.receiptsBefore = new Set(receiptsIn(await this.o.browser.text()));
  }

  /**
   * 동작 뒤에 새로 나타난 번호가 하나면 결과에 싣는다. 누르기 결과에는 화면 글이 없어, 모델이 따로 읽지 않으면
   * 완료 화면의 번호가 어디에도 남지 않았다(#269). 여럿이면 목록 화면이라 어느 것인지 모른다.
   */
  private async withReceipt(outcome: ToolOutcome): Promise<ToolOutcome> {
    const before = this.receiptsBefore;
    if (!before) return outcome;
    const fresh = receiptsIn(await this.o.browser.text()).filter((r) => !before.has(r));
    if (fresh.length !== 1) return outcome;
    return { ...outcome, receipts: fresh, text: `[완료 화면] ${fresh[0]} — 끝맺는 답에 그대로 적는다.\n${outcome.text}` };
  }

  async execute(tool: string, input: unknown, ctx: Pick<ToolContext, 'seq' | 'gate' | 'file'>): Promise<ToolOutcome> {
    if (!isComputerTool(tool)) return { ok: false, label: stepLabel(tool, input), text: `알 수 없는 도구: ${tool}` };
    const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    let pageUrl: string | null = null;
    let outcome: ToolOutcome;
    this.o.browser.waitingAt = 'run';
    const guarded = !!this.o.guardNaverSecurity && tool.startsWith('browser_');
    const refused = async (): Promise<ToolOutcome> => {
      await this.o.browser.blank();
      return { ok: false, label: stepLabel(tool, i, { failed: true }), text: NAVER_SETTINGS_TEXT };
    };
    if (guarded && isNaverSecurityPage(tool === 'browser_open' ? String(i.url ?? '') : (await this.o.browser.info()).url)) return refused();
    try {
      outcome = await this.run(tool, i, ctx, (u) => (pageUrl = u));
      if (pageUrl) outcome = { ...outcome, pageUrl };
    } catch (e) {
      if (e instanceof PageStalledError) throw e;
      if (e instanceof NaverSecurityPage) return refused();
      const known = e instanceof PathRejected || e instanceof BrowserToolError;
      // 자르기 전에 가린다.
      const text = known ? e.message : `도구 실행 실패: ${firstLine(await this.redact(e instanceof Error ? e.message : String(e)))}`;
      outcome = { ok: false, label: stepLabel(tool, i, { pageUrl, failed: true }), text };
    }
    // 도구가 도는 사이나 끝난 뒤에 옮겨 간 것도 본다.
    if (guarded && (isNaverSecurityPage(pageUrl ?? '') || isNaverSecurityPage((await this.o.browser.info()).url))) return refused();
    if (this.o.browser.takeTabMoved()) outcome = { ...outcome, text: `${TAB_MOVED_NOTE}\n${outcome.text}` };
    return {
      ...outcome,
      label: await this.redact(outcome.label),
      text: await this.redact(outcome.text),
      ...(outcome.pageUrl ? { pageUrl: await this.redact(outcome.pageUrl) } : {}),
    };
  }

  private async download(i: Record<string, unknown>, ctx: Pick<ToolContext, 'gate'>, seePage: (u: string) => void): Promise<ToolOutcome> {
    const { browser, fs } = this.o;
    const maxBytes = this.o.maxTransferBytes ?? MAX_TRANSFER_BYTES;
    const dir = this.o.downloadDir ?? DOWNLOAD_DIR;
    // 브라우저는 컨테이너에서 root 가 아닌 사용자로 돈다.
    await fs.exec('install', ['-d', '-m', '1777', dir]);
    let got: Downloaded;
    try {
      got = await browser.download(i.ref, { dir, maxBytes, startMs: 10_000, doneMs: 60_000 }, ctx.gate);
    } catch (e) {
      if (!(e instanceof DownloadFailed)) throw e;
      throw new BrowserToolError(DOWNLOAD_FAILED_TEXT[e.reason]);
    }
    const page = (await browser.info()).url;
    seePage(page);
    try {
      const data = await fs.readFile(got.path);
      if (data.byteLength > maxBytes) throw new BrowserToolError(DOWNLOAD_FAILED_TEXT.too_large);
      return { ok: true, label: stepLabel('browser_download', i), text: `「${got.name}」 파일(${data.byteLength}바이트)을 내려받았다`, attach: { name: got.name, mime: '', data, source: hostOf(got.url) ?? hostOf(page) } };
    } finally {
      await fs.exec('rm', ['-f', '--', got.path]).catch(() => {});
    }
  }

  /** 읽거나 찍은 원문을 저장하기 전에 지금 화면을 다시 본다. */
  private async keepable(): Promise<void> {
    if (this.o.guardNaverSecurity && isNaverSecurityPage((await this.o.browser.info()).url)) throw new NaverSecurityPage();
  }

  private redact(text: string): Promise<string> {
    this.o.browser.waitingAt = 'redact';
    return this.o.browser.vault.redact(text);
  }

  private async run(tool: ComputerToolName, i: Record<string, unknown>, ctx: Pick<ToolContext, 'seq' | 'gate' | 'file'>, seePage: (u: string) => void): Promise<ToolOutcome> {
    const { browser, fs, outputs, taskId } = this.o;
    switch (tool) {
      case 'browser_open': {
        this.receiptsBefore = null;
        const r = await browser.open(i.url);
        seePage(r.url);
        // 주소를 못 찾는 등으로 브라우저가 오류 페이지(chrome-error://)에 있으면 열린 것이 아니다.
        const errorPage = /^chrome-error:/.test(r.url);
        // 상태 번호를 주면 답에 그대로 적는다: 막힌 것은 말로 알리고 실패로 둔다.
        if (r.status !== null && REFUSED_STATUS.has(r.status)) return { ok: false, label: stepLabel(tool, i, { failed: true }), text: `${REFUSED_PAGE_TEXT}\n${r.title || '(제목 없음)'} — ${r.url}` };
        return { ok: true, label: stepLabel(tool, i, { failed: errorPage }), text: `열었다: ${r.title || '(제목 없음)'} — ${r.url}${r.status ? ` (HTTP ${r.status})` : ''}` };
      }
      case 'browser_read': {
        const r = await browser.read(i.scope);
        seePage(r.url);
        const snapshot = await this.redact(r.snapshot);
        // 모델이 어느 주소의 화면을 받았는지 나중에 볼 수 있게 저장에만 첫 줄을 더한다(쿼리·조각 제외).
        const head = await this.redact(`${r.title} — ${bare(r.url)}`);
        const data = new TextEncoder().encode(`${head}\n${snapshot}`);
        await this.keepable();
        const outputRef = await outputs.put({ taskId, seq: ctx.seq, kind: 'a11y', mime: 'text/plain; charset=utf-8', data });
        const cut = snapshot.length > MODEL_TEXT_LIMIT;
        const body = cut ? `${snapshot.slice(0, MODEL_TEXT_LIMIT)}\n…(길어서 여기까지만 보였다. scope 로 일부를 다시 읽는다)` : snapshot;
        const page = `${r.title} — ${r.url}\n${r.pendingFrames ? `${PENDING_FRAMES_NOTE}\n` : ''}${body}`;
        if (r.refused) return { ok: false, label: stepLabel(tool, i, { pageUrl: r.url, failed: true }), text: `${REFUSED_PAGE_TEXT}\n${page}`, outputRef };
        return this.withReceipt({ ok: true, label: stepLabel(tool, i, { pageUrl: r.url }), text: page, outputRef });
      }
      case 'browser_click': {
        await this.beforeAction();
        const r = await browser.click(i.ref, ctx.gate);
        seePage(r.url);
        return this.withReceipt({ ok: true, label: stepLabel(tool, i, { button: buttonName(r.pressed, this.typed) }), text: `눌렀다. 지금 페이지: ${r.title || '(제목 없음)'} — ${r.url}` });
      }
      case 'browser_type': {
        await this.beforeAction();
        if (typeof i.text === 'string') this.typed.add(i.text);
        const r = await browser.type(i.ref, i.text, i.submit, ctx.gate);
        seePage(r.url);
        return this.withReceipt({ ok: true, label: stepLabel(tool, i), text: `입력했다${i.submit ? '(제출)' : ''}. 지금 페이지: ${r.title || '(제목 없음)'} — ${r.url}` });
      }
      case 'browser_upload': {
        if (!ctx.file) throw new BrowserToolError('보관함에서 고른 파일만 올릴 수 있다');
        await this.beforeAction();
        const r = await browser.upload(i.ref, ctx.file, ctx.gate);
        seePage(r.url);
        return this.withReceipt({ ok: true, label: stepLabel(tool, i), text: `「${ctx.file.name}」 파일을 칸에 넣었다. 보내는 단추가 따로 있으면 눌러야 올라간다. 지금 페이지: ${r.title || '(제목 없음)'} — ${r.url}` });
      }
      case 'browser_download':
        return this.download(i, ctx, seePage);
      case 'browser_screenshot': {
        if (i.send === true) {
          const data = await browser.maskedScreenshot();
          await this.keepable();
          const outputRef = await outputs.put({ taskId, seq: ctx.seq, kind: 'screenshot', mime: 'image/png', data });
          // 사용자에게만 보낸다: 비밀 값을 다룬 작업에서 모델은 화면을 받지 않는다.
          return { ok: true, label: stepLabel(tool, i), text: '화면 사진을 채팅에 보냈다. 카드 번호·비밀번호·인증번호 칸은 가렸다.', outputRef, attach: { name: 'screenshot.png', mime: 'image/png', data, source: hostOf((await browser.info()).url) } };
        }
        const data = await browser.screenshot();
        await this.keepable();
        const outputRef = await outputs.put({ taskId, seq: ctx.seq, kind: 'screenshot', mime: 'image/png', data });
        return { ok: true, label: stepLabel(tool, i), text: '스크린샷을 찍었다', image: { data, mime: 'image/png' }, outputRef };
      }
      case 'file_write': {
        const append = i.append === true;
        const rel = normalizeTaskPath(taskId, i.path).rel;
        const prev = append ? (this.written.get(rel) ?? '') : '';
        const content = typeof i.content === 'string' ? prev + (await this.redact(i.content)) : i.content;
        const w = await writeTaskFile(fs, taskId, i.path, content);
        this.written.set(w.rel, content as string);
        return { ok: true, label: stepLabel(tool, { path: w.rel, append }), text: `${append ? '이어 썼다' : '썼다'}: ${w.rel} (모두 ${w.size}바이트)`, file: { path: w.rel, size: w.size } };
      }
    }
  }
}

const hostOf = (url: string): string | null => (/^https?:/.test(url) ? new URL(url).host : null);

const DOWNLOAD_FAILED_TEXT = {
  not_started: '이 요소를 눌러서는 내려받기가 시작되지 않았다. 내려받기 단추나 링크를 다시 찾는다',
  too_large: '파일이 너무 커서 내려받지 않았다',
  unfinished: '파일을 끝까지 받지 못했다',
} as const;


const TAB_MOVED_NOTE = '[창이 바뀜] 보던 창이 닫혀 앞의 창으로 돌아왔다. 앞서 읽은 ref 는 쓰지 말고 browser_read 로 다시 읽는다.';

const firstLine = (message: string): string => message.split('\n')[0]!.slice(0, 300);
