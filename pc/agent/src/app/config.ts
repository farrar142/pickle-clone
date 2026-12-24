// PC 프로그램이 `%LOCALAPPDATA%\Pickle` 에 두는 것(명세 08 §5).
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPcLevel, parsePrivateKey, type PcLevel } from '@pickle/pc-protocol';
import type { Registration } from '@pickle/pc-protocol/agent';

const FILE = 'config.json';

export type Config = Registration;

export function saveConfig(dir: string, config: Config): void {
  const path = join(dir, FILE);
  const privateKey = config.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
  writeFileSync(`${path}.tmp`, JSON.stringify({ ...config, privateKey }), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export function configText(dir: string): string | null {
  try {
    return readFileSync(join(dir, FILE), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** 등록한 적이 없으면 null. */
export function loadConfig(dir: string): Config | null {
  const text = configText(dir);
  if (text === null) return null;
  const saved = JSON.parse(text) as Omit<Config, 'privateKey'> & { privateKey: string };
  return { ...saved, privateKey: parsePrivateKey(saved.privateKey) };
}

export const forgetConfig = (dir: string): void => rmSync(join(dir, FILE), { force: true });

/** 적은 주소를 서버 주소로. `http` 는 이 PC 안(시험)만. */
export function serverUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text.includes('://') ? text : `https://${text}`);
  } catch {
    return null;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

const SERVER = 'server';

/** 처음에 물은 서버 주소. 등록을 다시 해도 묻지 않는다. */
export function loadServer(dir: string): string | null {
  try {
    return serverUrl(readFileSync(join(dir, SERVER), 'utf8'));
  } catch {
    return null;
  }
}

export const saveServer = (dir: string, server: string): void => writeFileSync(join(dir, SERVER), server);

const LOWERED = 'lowered-level';

/** 확장 팝업에서 낮춘 상한. 등록 파일과 따로 둔다(바뀌어도 다시 붙지 않는다). */
export function loadLowered(dir: string): PcLevel | null {
  try {
    const level = readFileSync(join(dir, LOWERED), 'utf8');
    return isPcLevel(level) ? level : null;
  } catch {
    return null;
  }
}

export const saveLowered = (dir: string, level: PcLevel): void => writeFileSync(join(dir, LOWERED), level);
