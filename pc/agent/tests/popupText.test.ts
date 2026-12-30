import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(new URL('../../extension/popup.js', import.meta.url), 'utf8');

/** 팝업 스크립트를 화면 없이 돌려 상태 줄을 읽는다. */
async function stateLine(status: object, language: string): Promise<string> {
  const elements = new Map<string, Record<string, unknown>>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, { options: [], addEventListener: () => {}, replaceChildren: () => {} });
    return elements.get(id)!;
  };
  runInNewContext(SOURCE, {
    document: { getElementById: element, createElement: () => ({}) },
    navigator: { language },
    chrome: { runtime: { sendMessage: async () => ({ status, borrowed: [] }), onMessage: { addListener: () => {} } } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return element('state').textContent as string;
}

describe('확장 팝업의 상태 줄', () => {
  const status = { pcName: 'PC', displayName: '나', level: 'ask_always', online: false, running: false };

  it.each([
    ['ko-KR', 'PC 프로그램을 새로 받아 주세요'],
    ['en-US', 'Please download the PC program again'],
    ['ja', 'PCプログラムを新しく入手してください'],
  ])('낮은 버전이면 새로 받으라고 한다 (%s)', async (language, text) => {
    expect(await stateLine({ ...status, outdated: true }, language)).toBe(text);
  });

  it('낮은 버전이 아니면 연결 상태를 보인다', async () => {
    expect(await stateLine(status, 'ko-KR')).toBe('서버 연결 안 됨');
  });
});
