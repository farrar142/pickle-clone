import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE, loadLauncherConfig, parseSize } from '../src/config.js';

const repo = (p: string) => readFileSync(new URL(`../../../../${p}`, import.meta.url), 'utf8');

describe('loadLauncherConfig', () => {
  it('기본값', () => {
    expect(loadLauncherConfig({})).toMatchObject({ image: DEFAULT_IMAGE, memLimitBytes: 1536 * 1024 * 1024, cpus: 1, maxConcurrent: 2, subnetPool: '10.240.0.0/16', port: 8090 });
  });
  it('다이제스트로 고정되지 않은 이미지는 시작하지 않는다', () => {
    expect(() => loadLauncherConfig({ COMPUTER_IMAGE: 'docker.io/onkernel/chromium-headless:latest' })).toThrow(/다이제스트/);
    expect(() => loadLauncherConfig({ COMPUTER_IMAGE: 'x@sha' + '256:abc' })).toThrow(/다이제스트/);
  });
  it('숫자·크기 검사', () => {
    expect(() => loadLauncherConfig({ COMPUTER_MAX_CONCURRENT: '0' })).toThrow();
    expect(parseSize('1536m')).toBe(1536 * 1024 ** 2);
    expect(parseSize('2g')).toBe(2 * 1024 ** 3);
    expect(() => parseSize('abc')).toThrow();
  });
  it('기본 이미지가 compose·.env.example 의 다이제스트와 같다(배포 스크립트가 미리 받는 것과 같은 이미지)', () => {
    expect(repo('docker-compose.prod.yml')).toContain(DEFAULT_IMAGE);
    expect(repo('.env.example')).toContain(`COMPUTER_IMAGE=${DEFAULT_IMAGE}`);
  });
});
