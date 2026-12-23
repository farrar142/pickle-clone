import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computerEnv, DEFAULT_IMAGE, loadLauncherConfig, parseSize } from '../src/config.js';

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
  it('컴퓨터에 넘기는 env: 영상은 켜지 않고, neko 비밀번호는 받은 값이며, 공인 주소를 밖에 묻지 않는다', () => {
    const env = Object.fromEntries(computerEnv({ adminPassword: 'a-pass', userPassword: 'u-pass' }).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
    expect(env).not.toHaveProperty('ENABLE_WEBRTC');
    expect(env).toMatchObject({
      WIDTH: '1280',
      HEIGHT: '720',
      NEKO_DESKTOP_SCREEN: '1280x720@25',
      NEKO_DESKTOP_INPUT_ENABLED: 'false',
      NEKO_WEBRTC_UDPMUX: '8081',
      NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD: 'a-pass',
      NEKO_ADMIN_PASSWORD: 'a-pass',
      NEKO_MEMBER_MULTIUSER_USER_PASSWORD: 'u-pass',
    });
    expect(new URL(env.NEKO_WEBRTC_IP_RETRIEVAL_URL!).hostname).toBe('127.0.0.1');
    expect(env.CHROMIUM_FLAGS!.split(' ')).toEqual(expect.arrayContaining(['--no-sandbox', '--kiosk', '--disable-blink-features=AutomationControlled']));
    expect(env.CHROMIUM_FLAGS).not.toMatch(/headless/);
  });
  it('live 설정', () => {
    expect(loadLauncherConfig({})).toMatchObject({ takeoverCpus: 2 });
    expect(loadLauncherConfig({ LAUNCHER_LIVE_CONTAINER: 'live-1', TAKEOVER_CPUS: '1.5' })).toMatchObject({ liveContainer: 'live-1', takeoverCpus: 1.5 });
  });
  it('기본 이미지는 computer-image 워크플로가 구운 것이다', () => {
    expect(DEFAULT_IMAGE).toBe(readFileSync(new URL('../../../../computer-image/image', import.meta.url), 'utf8').trim());
  });
  it('기본 이미지가 compose·.env.example 의 다이제스트와 같다(배포 스크립트가 미리 받는 것과 같은 이미지)', () => {
    expect(repo('docker-compose.prod.yml')).toContain(DEFAULT_IMAGE);
    expect(repo('.env.example')).toContain(`COMPUTER_IMAGE=${DEFAULT_IMAGE}`);
  });
});
