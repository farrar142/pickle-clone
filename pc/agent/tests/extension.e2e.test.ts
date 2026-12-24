// 실제 크롬 + 압축해제 확장 + native messaging + 중계 + 서버 컴퓨터와 같은 브라우저 도구.
import { ComputerTools, type ComputerFs, type OutputStore } from '@pickle/computer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extensionIdOf } from '../src/nativeHost.js';
import { findChrome } from './chrome.js';
import { EXTENSION_DIR, OTHER_EXTENSION_DIR, startPickle } from './harness.js';
import { startSite } from './site.js';

const chrome = findChrome();
/** 창을 내리는 것은 화면이 있어야 뜻이 있다. 윈도우 러너에서만 띄운다. */
const headless = process.platform !== 'win32' && !process.env.HEADED;

it.runIf(process.env.CI)('CI 에는 시험용 Chrome 이 있다', () => {
  expect(chrome).toBeTruthy();
});

const refOf = (text: string, role: string, name: string): string => {
  const ref = new RegExp(`${role} "${name}"[^\\n]*\\[ref=(\\w+)\\]`).exec(text)?.[1];
  expect(ref, `${role} "${name}" 이 없다:\n${text}`).toBeTruthy();
  return ref!;
};

// 크롬을 띄우는 흐름은 pc-windows 검사와 손으로 돌릴 때만. 다른 PR 의 서버 검사를 늘리지 않는다.
describe.skipIf(!chrome || !process.env.PC_E2E)(`확장 중계(${chrome?.mode === 'pipe' ? '정식 Chrome' : 'Chrome for Testing'}, ${headless ? 'headless' : '창'})`, { timeout: 15_000 }, () => {
  let pickle: Awaited<ReturnType<typeof startPickle>>;
  let site: Awaited<ReturnType<typeof startSite>>;
  let tools: ComputerTools;
  const images: Uint8Array[] = [];
  const outputs: OutputStore = {
    async put(o) {
      if (o.kind === 'screenshot') images.push(o.data);
      return `${o.seq}.${o.kind}`;
    },
  };
  const fs: ComputerFs = { exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }), writeFile: async () => {} };
  let seq = 0;

  const run = async (tool: string, input: object = {}): Promise<string> => {
    const started = Date.now();
    const r = await tools.execute(tool, input, { seq: ++seq });
    // 러너에서 어느 도구가 느린지 남긴다.
    process.stdout.write(`  ${tool} ${Date.now() - started}ms\n`);
    expect(r.ok, `${tool}: ${r.text}`).toBe(true);
    return r.text;
  };
  const screenshot = async (name: string): Promise<void> => {
    await run('browser_screenshot');
    const png = images.at(-1)!;
    expect([...png.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    // 러너가 남기는 화면.
    if (process.env.PC_E2E_OUT) await writeArtifact(`${name}.png`, png);
  };
  const writeArtifact = async (name: string, data: Uint8Array | string): Promise<void> => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(process.env.PC_E2E_OUT!, { recursive: true });
    await writeFile(`${process.env.PC_E2E_OUT}/${name}`, data);
  };
  /** 입력 → 누르기 → 읽어서 확인. */
  const typeAndClick = async (value: string): Promise<void> => {
    const read = await run('browser_read');
    await run('browser_type', { ref: refOf(read, 'textbox', '찾는 말'), text: value });
    await run('browser_click', { ref: refOf(read, 'button', '찾기') });
    expect(await run('browser_read')).toContain(`찾음: ${value}`);
  };
  const pages = async (): Promise<Array<{ targetId: string; url: string; attached: boolean }>> =>
    (await pickle.chrome.cdp<{ targetInfos: Array<{ targetId: string; type: string; url: string; attached: boolean }> }>('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');

  beforeAll(async () => {
    site = await startSite();
    pickle = await startPickle(chrome!, { headless, extensions: [OTHER_EXTENSION_DIR] });
    tools = new ComputerTools({ taskId: 'task-1', browser: pickle.session, fs, outputs });
  }, 60_000);
  afterAll(async () => {
    await pickle?.stop();
    await site?.stop();
  });

  it('직접 만든 열쇠로 고정한 ID 로 뜬다', async () => {
    const id = extensionIdOf(EXTENSION_DIR);
    if (chrome!.mode === 'pipe') expect(pickle.chrome.loaded[0]).toBe(id);
    const { targetInfos } = await pickle.chrome.cdp<{ targetInfos: Array<{ url: string }> }>('Target.getTargets');
    expect(targetInfos.map((t) => t.url)).toContain(`chrome-extension://${id}/background.js`);
  });

  it('열기 → 읽기 → 입력 → 누르기 → 화면 찍기', async () => {
    expect(await run('browser_open', { url: `${site.origin}/` })).toContain('가게');
    if (process.env.PC_E2E_OUT) await writeArtifact('read.txt', await run('browser_read'));
    await typeAndClick('사과');
    await screenshot('front');
  });

  it('다른 출처 프레임 안을 읽고 누르고 적는다', async () => {
    const read = await run('browser_read');
    await run('browser_type', { ref: refOf(read, 'textbox', '프레임 칸'), text: '안쪽' });
    await run('browser_click', { ref: refOf(read, 'button', '프레임 단추') });
    const after = await run('browser_read');
    expect(after).toContain('프레임에서 눌림');
    expect(after).toContain('안쪽');
  });

  it('사용자가 연 탭에는 붙지 않는다', async () => {
    await pickle.chrome.cdp('Target.createTarget', { url: `${site.origin}/popup?user=1`, newWindow: true });
    const all = await pages();
    expect(all.find((t) => t.url.includes('user=1'))).toMatchObject({ attached: false });
    expect(all.find((t) => t.url === `${site.origin}/`)).toMatchObject({ attached: true });
    await expect(pickle.bridge.link.request('send', { tabId: 1, method: 'Runtime.evaluate', params: { expression: '1' } })).rejects.toThrow('피클 탭이 아니다');
  });

  const window = async (url: string): Promise<{ targetId: string; windowId: number }> => {
    const { targetId } = (await pages()).find((t) => t.url === url)!;
    const { windowId } = await pickle.chrome.cdp<{ windowId: number }>('Browser.getWindowForTarget', { targetId });
    return { targetId, windowId };
  };

  it('피클 창 안에서 가려진 탭을 올려 읽고 누르고 찍는다', async () => {
    const own = await window(`${site.origin}/`);
    // 사용자가 피클 창에 새 탭을 연다(확장의 service worker 로 흉내).
    const { targetInfos } = await pickle.chrome.cdp<{ targetInfos: Array<{ targetId: string; url: string }> }>('Target.getTargets');
    const worker = targetInfos.find((t) => t.url.endsWith(`${extensionIdOf(EXTENSION_DIR)}/background.js`))!;
    const { sessionId } = await pickle.chrome.cdp<{ sessionId: string }>('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
    const expression = `chrome.storage.session.get('window').then(({ window }) => chrome.tabs.create({ windowId: window, url: '${site.origin}/popup?user=2', active: true })).then((t) => t.windowId)`;
    const { result } = await pickle.chrome.cdp<{ result: { value: number } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    await pickle.chrome.cdp('Target.detachFromTarget', { sessionId });
    expect(result.value).toBeTypeOf('number');
    expect((await window(`${site.origin}/`)).windowId).toBe(own.windowId);
    await typeAndClick('가려짐');
    await screenshot('hidden');
  });

  it('사용자 창이 위를 덮어도 읽고 누르고 찍는다', async () => {
    const user = await window(`${site.origin}/popup?user=1`);
    expect(user.windowId).not.toBe((await window(`${site.origin}/`)).windowId);
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId: user.windowId, bounds: { windowState: 'maximized' } });
    await pickle.chrome.cdp('Target.activateTarget', { targetId: user.targetId });
    await typeAndClick('덮임');
    await screenshot('covered');
  });

  it('최소화한 피클 창은 되살려 읽고 누르고 찍는다', async () => {
    const { windowId } = await window(`${site.origin}/`);
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    const { bounds } = await pickle.chrome.cdp<{ bounds: { windowState: string } }>('Browser.getWindowBounds', { windowId });
    expect(bounds.windowState).toBe('minimized');
    await run('browser_open', { url: `${site.origin}/?min=1` });
    await typeAndClick('최소화');
    await screenshot('minimized');
    await pickle.chrome.cdp('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  });

  it('새 탭을 따라가고 닫히면 돌아온다', async () => {
    await run('browser_open', { url: `${site.origin}/` });
    await run('browser_click', { ref: refOf(await run('browser_read'), 'link', '새 탭') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/popup`);
    const read = await run('browser_read');
    expect(read).toContain('새 창 내용');
    await run('browser_click', { ref: refOf(read, 'button', '마치기') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/`);
  });

  it('팝업 창을 따라가고 opener 가 있다', async () => {
    await run('browser_click', { ref: refOf(await run('browser_read'), 'button', '팝업') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/popup`);
    const read = await run('browser_read');
    expect(read).toContain('opener=true');
    await run('browser_click', { ref: refOf(read, 'button', '마치기') });
    await expect.poll(async () => (await pickle.session.info()).url, { timeout: 5000 }).toBe(`${site.origin}/`);
  });

  for (const [mode, name] of [['1', '다른 확장의 프레임'], ['shadow', '닫힌 shadow root 안 다른 확장의 프레임']] as const) {
    it(`${name}이 있는 페이지에서도 읽고 누르고 찍는다`, async () => {
      await run('browser_open', { url: `${site.origin}/?other=${mode}` });
      await typeAndClick(`다른 확장 ${mode}`);
      // 떼였다 다시 붙은 뒤에도 다른 출처 프레임이 읽힌다. 다른 확장의 것은 떼어 냈다.
      const read = await run('browser_read');
      expect(read).toContain('프레임 단추');
      expect(read).not.toContain('other extension frame');
      await screenshot(`other-${mode}`);
    });
  }

  it('거절한 명령 없이 끝난다', () => {
    expect(pickle.rejected).toEqual([]);
  });
});
