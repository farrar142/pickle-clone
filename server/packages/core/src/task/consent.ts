// MCP 연결 작업의 동의 허락(명세 23 §6): 남기는 것, 같은 허락인지 견주는 법, 인가 서버·모델의 글을 화면에 보이게 다루는 법.
import type { McpConsentView } from '@pickle/events';

/** 허락 카드의 「허락」 선택지에 남는다. 코드·토큰·`state`·인가 주소는 담지 않는다. */
export interface ConsentData {
  serverId: string;
  /** 인가 요청의 scope 와 동의 화면에서 모은 것(정렬). */
  scopes: string[];
  /** 인가 요청의 scope(정렬). 동의 화면 없이 돌아온 흐름은 이것으로 견준다. */
  requested: string[];
  /** 이 작업에서 넣은 아이디, 없으면 화면의 계정 이름. 모르면 null. */
  account: string | null;
  /** 누름을 막은 화면(출처와 경로). 동의 화면 없이 돌아온 카드는 null. */
  page: string | null;
  /** 누름을 막은 도구. 없으면 동의 화면 없이 돌아온 카드다. */
  tool?: string;
  /** 권한을 주는 화면이라고 판정됐거나 동의 화면 없이 돌아온 카드다. 이 「허락」만 뒤의 누름과 교환을 덮는다. */
  grants: boolean;
  /** 막은 누름의 해시. 덮지 않는 「허락」은 이 누름 한 번만 지나가게 한다. */
  press?: string;
}

/** 카드에 보일 것. */
export type ConsentView = McpConsentView;

export const CONSENT_APPROVE = 'o1';
export const CONSENT_DECLINE = 'o2';

export const consentOf = (r: { options: unknown }): ConsentData | null => (r.options as Array<{ consent?: ConsentData }> | null)?.[0]?.consent ?? null;

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** 앞서 누른 「허락」이 지금의 것을 덮는가. 계정을 모르는 허락은 덮지 않는다. */
export const covers = (record: ConsentData, now: ConsentData): boolean =>
  record.grants && record.serverId === now.serverId && same(record.requested, now.requested) && (now.page === null || same(record.scopes, now.scopes)) && record.account !== null && record.account === now.account;

/** 인가 서버·모델이 낸 글을 한 줄로: 줄바꿈·제어·방향 바꿈·폭 없는 글자와 꾸밈을 걷고 [max] 자로 자른다. */
export function oneLine(text: string, max: number): string {
  const plain = text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}`*~|<>]/gu, ' ')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...plain];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : plain;
}

/** RFC 6749 의 scope 글자. */
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]{1,128}$/;

/** 인가 주소의 `scope`. */
export const requestedScopes = (authorizeUrl: string): string[] => [...new Set((new URL(authorizeUrl).searchParams.get('scope') ?? '').split(/\s+/).filter((s) => SCOPE.test(s)))].sort();

/** [requested] 에, 서버가 지원한다고 한 scope 가운데 동의 화면에 적힌 것을 더한다. */
export function screenScopes(requested: readonly string[], supported: readonly string[], screen: string): string[] {
  const words = new Set((screen.match(/[A-Za-z0-9_.:/+-]+/g) ?? []).flatMap((w) => [w, w.replace(/[.:/+-]+$/, '')]));
  return [...new Set([...requested, ...supported.filter((s) => SCOPE.test(s) && words.has(s))])].sort();
}

const ALLOW_NAME = /\b(?:allow|approv|authori[sz]|grant|accept|consent|agree|permit)|허용|허락|승인|동의|수락|許可|承認|同意|授权|授權|允许|允許|İzin ver|Onayla|Kabul/i;

/** 단추 이름이 허용·승인 꼴이다. */
export const allowsLike = (names: readonly string[]): boolean => names.some((n) => ALLOW_NAME.test(n.normalize('NFKC').replace(/\p{Cf}/gu, '')));

const PERMISSION_LINE = /권한|접근|허용|액세스|permission|access|scope|allow|grant|authori[sz]|許可|権限|アクセス|权限|授权|访问|訪問|存取|授權|izin|erişim|yetki/i;

export const LINE_MAX = 80;
export const LINES_MAX = 8;

/** 화면에서 권한을 말하는 줄. */
export const permissionLines = (screen: string, scopes: readonly string[] = []): string[] =>
  [...new Set(screen.split('\n').filter((l) => PERMISSION_LINE.test(l) || scopes.some((s) => l.includes(s))).map((l) => oneLine(l, LINE_MAX)).filter(Boolean))].slice(0, LINES_MAX);

/** 누름의 화면. 쿼리(`code`·`state`)는 버린다. */
export function pageOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}
