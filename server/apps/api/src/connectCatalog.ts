// 연결 화면의 서비스 목록(명세 25 §2·§3): 운영자 파일을 시작할 때 한 번 읽어 검사하고 그림을 메모리에 두며, 주소를 줄과 짝짓는다.
// 파일이나 그림이 틀려도 던지지 않는다. 로그에는 몇째 줄과 틀린 칸만 적고 값은 싣지 않는다.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CONNECT_CATALOG_CATEGORIES, CONNECT_PROVIDERS, type ConnectCatalogDetail, type ConnectCatalogService } from '@pickle/protocol';
import { sniff } from '@pickle/storage';
import { sameServiceSites } from '@pickle/vault';
import { isStorableSite, registrableDomain } from './vaultSite.js';

const FILE_MAX_BYTES = 1024 * 1024;
const ROWS_MAX = 300;
const HOSTS_MAX = 5;
const ICON_MAX_BYTES = 64 * 1024;

export interface CatalogIcon {
  mime: 'image/png' | 'image/webp';
  bytes: Buffer;
  hash: string;
}

export interface CatalogEntry {
  /** 목록 응답에 싣는 칸. */
  card: Omit<ConnectCatalogService, 'linked' | 'connectable'>;
  detail: ConnectCatalogDetail;
  /** 짝짓기에만 쓰는 호스트(`domain` 과 `hosts`). `builtin` 이 있는 줄은 호스트로 짝짓지 않아 비어 있다. */
  hosts: readonly string[];
  icon: CatalogIcon | null;
}

/** id → 줄. 넣은 차례가 보이는 차례다. */
export type ConnectCatalog = ReadonlyMap<string, CatalogEntry>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const isLine = (v: unknown, max: number): v is string => isText(v, max) && !/[\r\n\u2028\u2029]/.test(v);
const isSite = (v: unknown): v is string => typeof v === 'string' && isStorableSite(v);
const isExample = (v: unknown): v is ConnectCatalogDetail['examples'][number] => isRecord(v) && isText(v.user, 100) && isText(v.doing, 60) && isText(v.answer, 300);
const isAbility = (v: unknown): v is ConnectCatalogDetail['abilities'][number] => isRecord(v) && isText(v.title, 40) && isText(v.say, 80);

interface Row {
  entry: Omit<CatalogEntry, 'icon'>;
  iconFile: string | null;
}

/** 한 줄을 읽는다. 틀리면 처음 틀린 칸의 이름. 모르는 칸은 버린다. */
function parseRow(raw: unknown): Row | { wrong: string } {
  if (!isRecord(raw)) return { wrong: '줄' };
  const { id, name, tagline, intro, examples, abilities } = raw;
  const category = CONNECT_CATALOG_CATEGORIES.find((c) => c === raw.category);
  const iconFile = raw.icon ?? null;
  const provider = raw.provider ?? null;
  const domain = raw.domain ?? null;
  const hosts = raw.hosts ?? [];
  const builtin = raw.builtin === undefined || raw.builtin === null ? null : CONNECT_PROVIDERS.find((p) => p === raw.builtin);
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id)) return { wrong: 'id' };
  if (!category) return { wrong: 'category' };
  if (!isLine(name, 40)) return { wrong: 'name' };
  if (!isLine(tagline, 40)) return { wrong: 'tagline' };
  if (iconFile !== null && (typeof iconFile !== 'string' || !/^[a-z0-9-]{1,40}\.(png|webp)$/.test(iconFile))) return { wrong: 'icon' };
  if (provider !== null && !isLine(provider, 40)) return { wrong: 'provider' };
  if (domain !== null && !isSite(domain)) return { wrong: 'domain' };
  if (!Array.isArray(hosts) || hosts.length > HOSTS_MAX || !hosts.every(isSite)) return { wrong: 'hosts' };
  if (builtin === undefined) return { wrong: 'builtin' };
  if (!isText(intro, 200)) return { wrong: 'intro' };
  if (!Array.isArray(examples) || examples.length !== 3 || !examples.every(isExample)) return { wrong: 'examples' };
  if (!Array.isArray(abilities) || abilities.length < 3 || abilities.length > 4 || !abilities.every(isAbility)) return { wrong: 'abilities' };
  return {
    iconFile,
    entry: {
      card: { id, category, name, tagline, icon: null, provider, domain, builtin },
      detail: { intro, examples: examples.map(({ user, doing, answer }) => ({ user, doing, answer })), abilities: abilities.map(({ title, say }) => ({ title, say })) },
      hosts: builtin ? [] : [...(domain ? [domain] : []), ...hosts],
    },
  };
}

/** 파일의 `services`. 파일 전체를 쓸 수 없으면 까닭을 적어 던진다. 빈 파일(`/dev/null`)은 빈 목록이다. */
function readRows(file: string): unknown[] {
  let text: string | null;
  try {
    text = statSync(file).size > FILE_MAX_BYTES ? null : readFileSync(file, 'utf8');
  } catch {
    throw new Error('읽지 못했다');
  }
  if (text === null) throw new Error('1MB 를 넘는다');
  if (!text.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('JSON 이 아니다');
  }
  if (!isRecord(parsed) || parsed.version !== 1) throw new Error('version 이 1 이 아니다');
  if (!Array.isArray(parsed.services)) throw new Error('services 가 배열이 아니다');
  if (parsed.services.length > ROWS_MAX) throw new Error(`${ROWS_MAX}줄을 넘는다`);
  return parsed.services;
}

/** 폴더의 그림 하나. 없거나 한도를 넘거나 내용이 확장자와 다르면 null. 이름은 [parseRow] 가 확인해 경로가 아니다. */
function readIcon(dir: string, name: string): CatalogIcon | null {
  const mime = name.endsWith('.png') ? 'image/png' : 'image/webp';
  try {
    const path = join(dir, name);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > ICON_MAX_BYTES) return null;
    const bytes = readFileSync(path);
    if (sniff(bytes, '').mime !== mime) return null;
    return { mime, bytes, hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
  } catch {
    return null;
  }
}

/** `CONNECT_CATALOG_FILE` 과 `CONNECT_CATALOG_ICONS_DIR` 을 읽는다. 값이 비었으면 로그 없이 목록이 없다. */
export function loadConnectCatalog(env: Record<string, string | undefined>): ConnectCatalog {
  const catalog = new Map<string, CatalogEntry>();
  const file = env.CONNECT_CATALOG_FILE?.trim();
  if (!file) return catalog;
  let rows: unknown[];
  try {
    rows = readRows(file);
  } catch (e) {
    console.error(`[api] 서비스 목록 파일을 쓰지 않는다: ${(e as Error).message}`);
    return catalog;
  }
  const dir = env.CONNECT_CATALOG_ICONS_DIR?.trim();
  rows.forEach((raw, i) => {
    const row = parseRow(raw);
    const wrong = 'wrong' in row ? row.wrong : catalog.has(row.entry.card.id) ? 'id' : null;
    if ('wrong' in row || wrong) return console.error(`[api] 서비스 목록의 ${i + 1}번째 줄을 뺐다. 틀린 칸: ${wrong}`);
    const icon = row.iconFile && dir ? readIcon(dir, row.iconFile) : null;
    if (row.iconFile && !icon) console.error(`[api] 서비스 목록의 ${i + 1}번째 줄은 그림 없이 보인다. 틀린 칸: icon`);
    catalog.set(row.entry.card.id, { ...row.entry, card: { ...row.entry.card, icon: icon?.hash ?? null }, icon });
  });
  return catalog;
}

/** [host] 가 드는 줄의 id. 맞은 값이 가장 긴 줄만이고, 가장 긴 줄이 여럿이면 모두다. */
export function entriesOfHost(catalog: ConnectCatalog, host: string): string[] {
  const domain = registrableDomain(host);
  let longest = 0;
  let ids: string[] = [];
  for (const [id, { hosts }] of catalog) {
    const matched = hosts.filter((v) => (host === v || host.endsWith(`.${v}`)) && registrableDomain(v) === domain);
    const length = Math.max(0, ...matched.map((v) => v.length));
    if (length === 0 || length < longest) continue;
    if (length > longest) ids = [];
    longest = length;
    ids.push(id);
  }
  return ids;
}

/** 저장한 로그인의 사이트가 드는 줄. 바로 드는 줄이 없을 때만 같은 서비스의 다른 사이트로 본다. */
export function entriesOfSite(catalog: ConnectCatalog, site: string): string[] {
  const own = entriesOfHost(catalog, site);
  return own.length ? own : [...new Set(sameServiceSites(site).flatMap((peer) => entriesOfHost(catalog, peer)))];
}
