// 맡긴 일을 처음부터 끝까지(명세 21 §16.18): 가짜 사이트 + 실제 Chromium + 실제 컴퓨터 도구, 모델만 대본이다.
// 서류 발급·신청, 항공권 예약, 거래 내역 분석, 취소표를 지켜보다 예매. 실제 사이트에는 붙지 않는다.
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession, ComputerTools, type ComputerFs, type Launcher } from '@pickle/computer';
import { runAutomationJob, sweepAutomations } from '@pickle/core/automation/engine.js';
import { gatedPush } from '@pickle/core/notify/gate.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { artifacts, messages, permissionRequests, tasks } from '@pickle/db';
import { createAutomation } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { MemoryStore } from '@pickle/storage';
import { answerPermission } from '../../../api/src/permission.js';
import { findChromium, launchChromium, type RunningChromium } from '../../../../packages/computer/tests/chromium.js';
import { sharedKey } from '../../src/watch/shared.js';
import type { PageFetcher } from '../../src/watch/pageFetcher.js';
import { webWatcher } from '../../src/watch/watcher.js';
import { LauncherComputer, type ComputerBackend } from '../../src/computer/launcherComputer.js';
import { runTask } from '../../src/run/task.js';
import { scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

const exe = findChromium();

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><main><h1>${title}</h1>${body}</main>`;
const form = (action: string, body: string) => `<form method="get" action="${action}">${body}</form>`;
const PAGES: Record<string, string> = {
  '/civil': page('증명서 신청', form('/civil/done', '<label>신청인 <input name="who"></label><label>첨부 <input type="file" aria-label="신분 확인 파일" onchange="document.getElementById(\'got\').textContent=this.files[0].name"></label><p id="got"></p><button>신청하기</button>')),
  '/civil/done': page('발급 완료', '<a href="/civil/file" download>증명서 받기</a>'),
  '/air': page('항공권', '<p>09:00 출발 59,000원</p><a href="/air/passenger">이 항공편 고르기</a>'),
  '/air/passenger': page('탑승객', form('/air/pay', '<label>탑승객 <input name="who"></label><button>다음</button>')),
  '/air/pay': page('결제', form('/air/done', '<p>합계 59,000원</p><button>결제하기</button>')),
  '/air/done': page('예약 확정', '<p>예약 번호 AB12CD</p><label>카드 번호 <input value="4111 1111 1111 1111" autocomplete="cc-number"></label>'),
  '/bank': page('거래 내역', '<table><tr><th>날짜</th><th>내용</th><th>금액</th></tr><tr><td>12-01</td><td>커피</td><td>4,500</td></tr><tr><td>12-02</td><td>교통</td><td>1,400</td></tr></table><a href="/bank/file" download>내역 내려받기</a>'),
  '/show/book': page('좌석 선택', form('/show/pay', '<label>예매자 <input name="who"></label><button>다음</button>')),
  '/show/pay': page('결제', form('/show/done', '<p>합계 77,000원</p><button>결제하기</button>')),
  '/show/done': page('예매 확정', '<p>예매 번호 ZZ99</p>'),
};
const show = (open: boolean) =>
  `<!doctype html><meta charset="utf-8"><title>공연</title><script type="application/ld+json">{"@type":"Product","offers":{"price":77000,"priceCurrency":"KRW","availability":"https://schema.org/${open ? 'InStock' : 'OutOfStock'}"}}</script><main><h1>공연</h1>${open ? '<a href="/show/book">좌석 고르기</a>' : '<p>매진</p>'}</main>`;
const FILES: Record<string, { name: string; type: string; body: string }> = {
  '/civil/file': { name: 'certificate.pdf', type: 'application/pdf', body: '%PDF-1.7 stub' },
  '/bank/file': { name: 'history.csv', type: 'text/csv', body: 'date,memo,amount\n12-01,coffee,4500\n12-02,bus,1400\n' },
};

/** 대본 모델이 직전까지의 도구 결과에서 마지막으로 본 요소의 ref. */
const ref = (p: Prompt, role: string, name: string): string => {
  const found = [...p.json.matchAll(new RegExp(`${role} [\\\\"]*${name}[\\\\"]*(?: \\[(?!ref=)[^\\]]*\\])*:? \\[ref=([a-z0-9]+)\\]`, 'g'))].at(-1)?.[1];
  if (!found) throw new Error(`접근성 트리에 ${role} 「${name}」 이 없다: ${p.json.slice(-500)}`);
  return found;
};

type Turn = (p: Prompt) => { name: string; input?: unknown } | string;

describe.skipIf(!exe)('브라우저에 맡긴 일 시나리오', () => {
  let e: Env;
  let chrome: RunningChromium;
  let origin = '';
  let downloadDir = '';
  const hits: string[] = [];
  let seatsOpen = false;
  const store = new MemoryStore();
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    hits.push(path);
    const file = FILES[path];
    if (file) {
      res.writeHead(200, { 'content-type': file.type, 'content-disposition': `attachment; filename="${file.name}"` });
      return res.end(file.body);
    }
    const body = path === '/show' ? show(seatsOpen) : PAGES[path];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? '');
  });

  // 컨테이너의 `/fs` 자리는 이 기계의 파일로 갈음한다(브라우저도 이 기계에서 돈다).
  const fs: ComputerFs = {
    exec: async (c, args) => {
      if (c === 'rm') await rm(args.at(-1)!, { force: true });
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    writeFile: async () => {},
    readFile: async (p) => new Uint8Array(await readFile(p)),
  };
  const backend: ComputerBackend = {
    async connect(ep, taskId, outputs) {
      const browser = await BrowserSession.connect(`http://${ep.host}:${ep.cdpPort}`, { guard: { ownHosts: [ep.host], allow: (u) => u.startsWith(origin) } });
      const tools = new ComputerTools({ taskId, browser, fs, outputs, downloadDir });
      return { execute: (tool, input, ctx) => tools.execute(tool, input, ctx), uploadTarget: (r) => browser.uploadTarget(r), close: () => browser.close(), waitingAt: () => browser.waitingAt, vault: browser.vault, probe: browser.probe, takeover: browser.takeover };
    },
  };

  beforeAll(async () => {
    e = await createEnv();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    chrome = await launchChromium(exe!);
    downloadDir = await mkdtemp(join(tmpdir(), 'pickle-scenario-'));
  });
  afterAll(async () => {
    await chrome?.stop();
    server.closeAllConnections();
    server.close();
    await rm(downloadDir, { recursive: true, force: true });
    await e.close();
  });

  const makeComputer = () => {
    const running = new Set<string>();
    const cdp = new URL(chrome.cdpUrl);
    const launcher: Launcher = {
      create: async (taskId) => (running.add(taskId), { host: cdp.hostname, cdpPort: Number(cdp.port), apiPort: 1 }),
      delete: async (taskId) => void running.delete(taskId),
      list: async () => ({ containers: [...running].map((taskId) => ({ taskId, id: taskId, state: 'running', createdAt: new Date().toISOString() })), networks: [] }),
      ensureVolume: async () => {},
      removeVolume: async () => {},
    };
    return new LauncherComputer({ launcher, backend, waitReady: async () => {} });
  };

  /** 대본대로 돌리고, 뜨는 허락 카드는 모두 첫 버튼으로 답한다. */
  async function run(start: string, userId: string, turns: Turn[]) {
    const computer = makeComputer();
    let i = 0;
    const { router, seen } = scriptedRouter((p) => {
      const turn = turns[i++]?.(p) ?? '마쳤어요';
      return typeof turn === 'string' ? textReply(turn) : toolReply([{ id: `s${i}`, name: turn.name, input: turn.input ?? {} }]);
    });
    const { taskId } = await seedTask(e, userId, [{ id: 's0', name: 'browser_open', input: { url: `${origin}${start}` } }]);
    const events = await collectEvents(e, userId);
    const done = runTask({ db: e.t.db, redis: e.redis, router, computer, store }, taskId);
    let over = false;
    void done.finally(() => (over = true)).catch(() => {});
    const asked: { title: string; rows: unknown }[] = [];
    const cards = () => events.got.filter((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2').length;
    for (;;) {
      await Promise.race([events.until(() => cards() > asked.length), done]);
      if (over && cards() <= asked.length) break;
      const request = (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).find((r) => r.status === 'open')!;
      asked.push({ title: request.title, rows: request.rows });
      expect(await answerPermission({ db: e.t.db, redis: e.redis, now: Date.now }, { userId, requestId: request.id, optionId: 'o1' })).toBe('ok');
    }
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.id, taskId));
    const files = await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
    const said = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => m.kind === 'file');
    return { status: task!.status, asked, files, said, last: seen.at(-1)!.json };
  }

  it('서류: 보관함 파일을 붙여 신청하고, 발급된 서류를 받고, 끝난 화면을 보낸다', async () => {
    const userId = await newSettingUser(e);
    const key = `users/${userId}/id.pdf`;
    await store.put(key, new TextEncoder().encode('id'), 'application/pdf');
    const [mine] = await e.t.db.insert(artifacts).values({ userId, name: '신분증명.pdf', mime: 'application/pdf', size: 2, objectKey: key }).returning();
    const r = await run('/civil', userId, [
      () => ({ name: 'browser_read' }),
      (p) => ({ name: 'browser_upload', input: { ref: ref(p, 'button', '신분 확인 파일'), file: mine!.id } }),
      (p) => ({ name: 'browser_type', input: { ref: ref(p, 'textbox', '신청인'), text: '홍길동' } }),
      () => ({ name: 'ask_permission', input: { emoji: '📄', title: '증명서를 신청할까요?', rows: [{ label: '신청인', value: '홍길동' }], options: [{ label: '신청하기' }, { label: '그만두기' }] } }),
      (p) => ({ name: 'browser_click', input: { ref: ref(p, 'button', '신청하기') } }),
      () => ({ name: 'browser_read' }),
      (p) => ({ name: 'browser_download', input: { ref: ref(p, 'link', '증명서 받기') } }),
      () => ({ name: 'browser_screenshot', input: { send: true } }),
      () => '증명서를 받았어요',
    ]);
    expect(r.status).toBe('succeeded');
    expect(r.asked.map((a) => a.title)).toEqual(['파일을 올릴까요?', '증명서를 신청할까요?']);
    expect(r.asked[0]!.rows).toContainEqual({ label: '파일', value: '신분증명.pdf' });
    expect(hits).toContain('/civil/done');
    expect(r.files.map((f) => [f.mime, f.source])).toEqual([['application/pdf', new URL(origin).host], ['image/png', new URL(origin).host]]);
    expect(r.said).toHaveLength(2);
  }, 20_000);

  it('항공권: 고르고 탑승객을 적고, 결제 직전에 확인받아 예약하고, 확정 화면을 보낸다', async () => {
    const userId = await newSettingUser(e);
    const r = await run('/air', userId, [
      () => ({ name: 'browser_read' }),
      (p) => ({ name: 'browser_click', input: { ref: ref(p, 'link', '이 항공편 고르기') } }),
      () => ({ name: 'browser_read' }),
      (p) => ({ name: 'browser_type', input: { ref: ref(p, 'textbox', '탑승객'), text: '홍길동' } }),
      (p) => ({ name: 'browser_click', input: { ref: ref(p, 'button', '다음') } }),
      () => ({ name: 'browser_read' }),
      () => ({ name: 'ask_permission', input: { emoji: '✈️', title: '항공권을 결제할까요?', rows: [{ label: '합계', value: '59,000원' }], options: [{ label: '결제하기' }, { label: '그만두기' }] } }),
      (p) => ({ name: 'browser_click', input: { ref: ref(p, 'button', '결제하기') } }),
      () => ({ name: 'browser_screenshot', input: { send: true } }),
      () => '예약했어요',
    ]);
    expect(r.status).toBe('succeeded');
    expect(r.asked.map((a) => a.title)).toEqual(['항공권을 결제할까요?']);
    expect(hits.filter((h) => h === '/air/done')).toHaveLength(1);
    expect(r.files.map((f) => f.mime)).toEqual(['image/png']);
  }, 20_000);

  it('거래 내역: 내역을 읽고 파일을 받아 정리해 알린다', async () => {
    const userId = await newSettingUser(e);
    const r = await run('/bank', userId, [
      () => ({ name: 'browser_read' }),
      (p) => ({ name: 'browser_download', input: { ref: ref(p, 'link', '내역 내려받기') } }),
      (p) => (p.json.includes('4,500') && p.json.includes('1,400') ? '12월 지출은 5,900원이에요' : '내역을 읽지 못했어요'),
    ]);
    expect(r.status).toBe('succeeded');
    expect(r.asked).toEqual([]);
    expect(r.files.map((f) => [f.name, f.source, f.tainted])).toEqual([['history.csv', new URL(origin).host, true]]);
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => JSON.stringify(m.body)).join('')).toContain('5,900원');
  }, 20_000);

  it.each([
    { action: 'task', what: '부탁받았으면 예매하고 결제는 허락 카드에서 멈춘다' },
    { action: 'notify', what: '부탁받지 않았으면 알리기만 한다' },
  ] as const)('취소표($action): 매진에서 자리가 나면 알리고, $what', async ({ action }) => {
    const userId = await newSettingUser(e);
    let now = new Date();
    const push = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async () => {} };
    const deps = { db: e.t.db, redis: e.redis, now: () => now, push: gatedPush(e.t.db, push, () => now), connect: loadConnectSettings({}), queues: e.queues } as unknown as FeatureDeps;
    const fetcher: PageFetcher = {
      fetch: async (url) => {
        const res = await fetch(url);
        return { ok: true, status: res.status, url, contentType: 'text/html', text: await res.text() };
      },
    };
    const watchers = [webWatcher({ fetcher, takeExtract: async () => ({ ok: true }) })];
    const url = `${origin}/show`;
    const check = async () => {
      await sweepAutomations(deps, { enabled: true, watchers });
      for (const job of await e.queues.automations.getJobs(['waiting', 'delayed'])) {
        await job.remove();
        await runAutomationJob(deps, watchers, job.data);
      }
    };
    const said = async () => (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => JSON.stringify(m.body)).join('\n');
    const made = () => e.t.db.select().from(tasks).where(eq(tasks.userId, userId));

    seatsOpen = false;
    await e.redis.del(sharedKey('page', url));
    await createAutomation(e.t.db, e.redis, { userId, title: '취소표', instruction: '자리가 나면 예매해 줘', trigger: { type: 'web', url, watch: 'stock', seats: true }, action, options: { repeat: 'once', ringAtNight: false } }, now);
    await check();
    expect(await said()).not.toContain('지금 살 수 있어요');
    expect(await made()).toEqual([]);

    seatsOpen = true;
    now = new Date(now.getTime() + 10 * 60_000);
    // 나눠 받은 답의 수명은 Redis 의 시계라 지워서 당긴다.
    await e.redis.del(sharedKey('page', url));
    await check();
    if (action === 'notify') {
      expect(await said()).toContain('지금 살 수 있어요');
      expect(await made()).toEqual([]);
      return;
    }
    const [task] = await made();
    const turns: Turn[] = [
      () => ({ name: 'browser_open', input: { url } }),
      () => ({ name: 'browser_read' }),
      (p) => ({ name: 'browser_click', input: { ref: ref(p, 'link', '좌석 고르기') } }),
      () => ({ name: 'browser_read' }),
      (p) => ({ name: 'browser_type', input: { ref: ref(p, 'textbox', '예매자'), text: '홍길동' } }),
      (p) => ({ name: 'browser_click', input: { ref: ref(p, 'button', '다음') } }),
      () => ({ name: 'browser_read' }),
      () => ({ name: 'ask_permission', input: { emoji: '🎫', title: '예매를 결제할까요?', rows: [{ label: '합계', value: '77,000원' }], options: [{ label: '결제하기' }, { label: '그만두기' }] } }),
    ];
    let i = 0;
    const { router } = scriptedRouter((p) => {
      const turn = turns[i++]?.(p) ?? '마쳤어요';
      return typeof turn === 'string' ? textReply(turn) : toolReply([{ id: `s${i}`, name: turn.name, input: turn.input ?? {} }]);
    });
    const events = await collectEvents(e, userId);
    const done = runTask({ db: e.t.db, redis: e.redis, router, computer: makeComputer(), store }, task!.id);
    await events.until(() => events.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2'));
    const open = (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, task!.id))).filter((r) => r.status === 'open');
    expect(open.map((r) => r.title)).toEqual(['예매를 결제할까요?']);
    expect(hits).toContain('/show/pay');
    expect(hits).not.toContain('/show/done');
    // 그만두면 결제 단추는 눌리지 않은 채 끝난다.
    expect(await answerPermission({ db: e.t.db, redis: e.redis, now: Date.now }, { userId, requestId: open[0]!.id, optionId: 'o2' })).toBe('ok');
    await done;
    expect(hits).not.toContain('/show/done');
  }, 20_000);
});
