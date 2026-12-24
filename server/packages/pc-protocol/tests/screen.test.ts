import { describe, expect, it } from 'vitest';
import * as p from '../src/index.js';

const grant: p.AppGrantCard = { kind: 'app-grant', app: { kind: 'signed', signer: 'CN=Example', path: 'c:\\app\\a.exe' }, name: '앱', publisher: 'Example', location: 'c:\\app\\a.exe' };
const act: p.ScreenActCard = { kind: 'screen-act', appId: p.appId(grant.app), program: '앱', windowTitle: '창', target: '보내기', fields: [{ name: '받는 사람', value: '가' }], selected: [], typed: '안녕', preview: { id: 'p1', sha256: 'h', rect: [1, 2, 3, 4] } };
const statement: p.ScreenActStatement = { pcId: 'pc', taskId: 't', seq: 1, tool: 'screen_press', inputHash: 'x', reasons: ['send'], card: act, nonce: 'n', expiresAt: 1 };

describe('화면 도구의 입력', () => {
  it.each<[string, p.PcToolName, object, boolean]>([
    ['누르기', 'screen_press', { ref: 'e1', effect: 'none' }, true],
    ['effect 를 빼면', 'screen_press', { ref: 'e1' }, false],
    ['정하지 않은 키', 'screen_key', { key: 'Ctrl+V', effect: 'none' }, false],
    ['2,000자를 넘는 글', 'screen_type', { ref: 'e1', text: 'a'.repeat(2001), mode: 'insert', effect: 'none' }, false],
    ['ref 로 굴리기', 'screen_scroll', { ref: 'e1', amount: -3 }, true],
    ['좌표로 굴리기', 'screen_scroll', { capture: 'c1', x: 1, y: 2, amount: 3 }, true],
    ['ref 와 좌표를 함께', 'screen_scroll', { ref: 'e1', x: 1, amount: 3 }, false],
    ['좌표가 모자람', 'screen_scroll', { capture: 'c1', x: 1, amount: 3 }, false],
  ])('%s', (_, tool, input, ok) => {
    expect(p.checkPcInput(tool, input) === null).toBe(ok);
  });
});

describe('화면 카드', () => {
  it('보이는 값이 하나라도 다르면 서명 글이 다르다', () => {
    const base = p.screenActMessage(statement);
    const changed: Partial<p.ScreenActCard>[] = [{ program: 'b' }, { windowTitle: 'b' }, { target: '' }, { fields: [] }, { selected: ['a'] }, { typed: '다른' }, { appId: 'b' }, { preview: { id: 'p1', sha256: 'h', rect: [1, 2, 3, 5] } }, { preview: undefined }];
    for (const change of changed) expect(p.screenActMessage({ ...statement, card: { ...act, ...change } })).not.toBe(base);
    for (const change of [{ reasons: ['pay' as const] }, { seq: 2 }, { inputHash: 'y' }, { nonce: 'm' }]) expect(p.screenActMessage({ ...statement, ...change })).not.toBe(base);
    const g = (card: p.AppGrantCard) => p.appGrantMessage({ pcId: 'pc', card, nonce: 'n', expiresAt: 1 });
    for (const change of [{ name: 'b' }, { publisher: '' }, { location: 'd' }, { app: { kind: 'file' as const, path: 'c:\\app\\a.exe', sha256: 's' } }]) expect(g({ ...grant, ...change })).not.toBe(g(grant));
  });

  it('PC 가 보낸 꼴을 확인한다', () => {
    const ask = (screen: unknown) => p.isPcResult({ status: 'ask', tainted: false, ask: { nonce: 'n', folder: '', expiresAt: 1, reasons: [], screen } });
    expect([ask(grant), ask(act), ask(undefined)]).toEqual([true, true, true]);
    expect([ask({ ...grant, app: { kind: 'signed', path: 'x' } }), ask({ ...act, fields: [{ name: 1 }] }), ask({ kind: 'other' })]).toEqual([false, false, false]);
    expect(p.isPcResult({ status: 'paused', tainted: true, why: 'user', typed: 3 })).toBe(true);
    expect(p.isPcResult({ status: 'paused', tainted: true, why: 'x' })).toBe(false);
  });
});
