import { describe, expect, it } from 'vitest';
import { resolveBundle, validateBundle, type Bundle, type ResolvedNode } from '../src/index.js';
import { fixture } from './fixtures.js';

describe('번들 검증(낼 때)', () => {
  it('§10 예시 번들(task-card)이 통과한다', () => {
    const r = validateBundle(fixture('bundles/task-card.bundle.json'));
    expect(r.ok).toBe(true);
  });

  const cases = fixture<{
    invalid: { name: string; bundle: unknown }[];
    valid: { name: string; bundle: unknown }[];
  }>('bundles/invalid.cases.json');

  it.each(cases.invalid)('거부: $name', (c) => {
    const r = validateBundle(c.bundle);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.length).toBeGreaterThan(0);
  });
  it.each(cases.valid)('통과: $name', (c) => {
    const r = validateBundle(c.bundle);
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
  });

  it('문법 오류 식의 위치(path)를 알려 준다', () => {
    const r = validateBundle({
      schema: 1, name: 't', version: 1,
      root: { type: 'Column', children: [{ type: 'Text', text: 'ok' }, { type: 'Text', text: '{{ 1 + }}' }] },
    });
    expect(r).toMatchObject({ ok: false, issues: [{ path: '/root/children/1/text' }] });
  });
});

describe('번들 풀기 fixtures', () => {
  const task = fixture<{
    bundle: string;
    cases: { name: string; state: never; now: string; expect: ResolvedNode | null }[];
  }>('bundles/task-card.cases.json');
  const bundle = fixture<Bundle>(`bundles/${task.bundle}`);
  it.each(task.cases)('task-card: $name', (c) => {
    expect(resolveBundle(bundle, { state: c.state, now: c.now })).toStrictEqual(c.expect);
  });

  const { cases } = fixture<{
    cases: { name: string; bundle: Bundle; state: never; now: string; expect: ResolvedNode | null }[];
  }>('bundles/resolve.cases.json');
  it.each(cases)('$name', (c) => {
    expect(resolveBundle(c.bundle, { state: c.state, now: c.now })).toStrictEqual(c.expect);
  });
});

describe('허락 카드·작업 카드@2 fixtures', () => {
  for (const file of ['permission-card.cases.json', 'permission-card-2.cases.json', 'task-card-2.cases.json', 'task-card-3.cases.json', 'task-card-4.cases.json', 'task-card-5.cases.json', 'vault-card.cases.json', 'takeover-card.cases.json']) {
    const doc = fixture<{ bundle: string; cases: { name: string; bundle?: Bundle; state: never; now: string; expect: ResolvedNode | null }[] }>(`bundles/${file}`);
    const base = fixture<Bundle>(`bundles/${doc.bundle}`);
    it.each(doc.cases)(`${doc.bundle}: $name`, (c) => {
      expect(resolveBundle(c.bundle ?? base, { state: c.state, now: c.now })).toStrictEqual(c.expect);
    });
  }
});
