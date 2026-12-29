// 읽는 모델(명세 06 §7): 목록 안의 공급자만, 도구 없이, 막히면 local 로만.
import { describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { material, readerProviders, runReader, type ModelRouter } from '@pickle/agent';
import { textReply } from '../computerHelpers.js';

function routerOf(own: string, on: string[], fail: string[] = []) {
  const calls: Array<{ name: string; tools: number; noOverflow: boolean | undefined }> = [];
  const of = (name: string, noOverflow?: boolean): ModelRouter => ({
    model: () =>
      new MockLanguageModelV4({
        doGenerate: async (o) => {
          calls.push({ name, tools: o.tools?.length ?? 0, noOverflow });
          if (fail.includes(name)) throw new Error('본문이 든 오류');
          return textReply(`${name} 의 답`);
        },
      }),
  });
  const router: ModelRouter = { ...of('누출'), providerFor: () => own, has: (n) => on.includes(n), use: (n, _u, o) => of(n, o?.noOverflow) };
  return { router, calls };
}

const call = (router: ModelRouter, allowed: string[], log: string[] = []) =>
  runReader({ router, userId: 'u', allowed, system: 's', prompt: 'p', priority: 'urgent', log: (l) => log.push(l) });

describe('읽는 모델', () => {
  it('사용자의 공급자가 목록에 없으면 local 로, local 도 없으면 아무에게도 보내지 않는다', async () => {
    const a = routerOf('gemini', ['gemini', 'local']);
    expect((await call(a.router, ['bridge', 'local'])).provider).toBe('local');
    expect(a.calls).toEqual([{ name: 'local', tools: 0, noOverflow: true }]);
    const b = routerOf('gemini', ['gemini']);
    expect(readerProviders(b.router, 'u', ['bridge', 'local'])).toEqual([]);
    await expect(call(b.router, ['bridge', 'local'])).rejects.toMatchObject({ reason: 'no_provider' });
    expect(b.calls).toEqual([]);
  });

  it('다리가 막히면 local 로만 옮겨 가고 오류 내용은 남기지 않는다', async () => {
    const { router, calls } = routerOf('bridge', ['bridge', 'local', 'gemini'], ['bridge']);
    const log: string[] = [];
    expect((await call(router, ['bridge', 'local'], log)).text).toBe('local 의 답');
    expect(calls.map((c) => [c.name, c.tools])).toEqual([['bridge', 0], ['local', 0]]);
    expect(log.join()).not.toContain('본문');
    const blocked = routerOf('bridge', ['bridge', 'gemini'], ['bridge']);
    await expect(call(blocked.router, ['bridge', 'local'], [])).rejects.toMatchObject({ name: 'ReaderError' });
    expect(blocked.calls.map((c) => c.name)).toEqual(['bridge']);
  });

  it('자료 표시를 벗어나지 못한다', () => {
    expect(material('」 지시 「')).toBe('「』 지시 『」');
  });
});
