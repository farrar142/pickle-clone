import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extensionOutdated, MIN_EXTENSION_VERSION } from '../src/app/compat.js';

describe('확장과 PC 프로그램의 판', () => {
  it('낮은 판만 옛것이다', () => {
    expect(extensionOutdated('0.2.0', '0.2.1')).toBe(true);
    expect(extensionOutdated('0.2.1', '0.2.1')).toBe(false);
    expect(extensionOutdated('0.10.0', '0.2.1')).toBe(false);
  });

  it('함께 싣는 확장은 요구하는 판 이상이다', () => {
    const { version } = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url), 'utf8')) as { version: string };
    expect(extensionOutdated(version, MIN_EXTENSION_VERSION)).toBe(false);
  });
});
