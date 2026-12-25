// robots.txt 판정(RFC 9309). 로그인 없이 보는 공개 페이지만 따른다(명세 11 §9).

/** `fetcher` 의 User-Agent 제품 이름. */
export const ROBOTS_AGENT = 'pickle-fetcher';

export interface RobotsRule {
  allow: boolean;
  path: string;
}

const MAX_RULES = 500;
const MAX_PATH = 500;

/** 우리에게 해당하는 묶음의 규칙. 이름을 부른 묶음이 있으면 그것만, 없으면 `*`. */
export function robotsRules(text: string): RobotsRule[] {
  const named: RobotsRule[] = [];
  const any: RobotsRule[] = [];
  let agents: string[] = [];
  let inRules = false;
  let calledUs = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const found = /^\s*([A-Za-z-]+)\s*:\s*([^#]*)/.exec(line);
    if (!found) continue;
    const field = found[1]!.toLowerCase();
    const value = found[2]!.trim();
    if (field === 'user-agent') {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value.toLowerCase());
      if (value.toLowerCase() === ROBOTS_AGENT) calledUs = true;
    } else if (field === 'allow' || field === 'disallow') {
      inRules = true;
      if (!value || value.length > MAX_PATH) continue;
      const rule = { allow: field === 'allow', path: value };
      if (agents.includes(ROBOTS_AGENT) && named.length < MAX_RULES) named.push(rule);
      else if (agents.includes('*') && any.length < MAX_RULES) any.push(rule);
    }
  }
  return calledUs ? named : any;
}

/** `*` 와 끝의 `$` 만 안다. 남이 쓴 규칙이라 정규식으로 바꾸지 않는다(되짚기 폭주). */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  if (parts.length === 1) return !anchored || at === path.length;
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = parts.at(-1)!;
  return anchored ? path.length - last.length >= at && path.endsWith(last) : path.indexOf(last, at) >= 0;
}

/** 가장 긴 규칙이 이긴다. 길이가 같으면 허락. */
export function robotsAllow(rules: readonly RobotsRule[], url: string): boolean {
  const parsed = new URL(url);
  const path = `${parsed.pathname}${parsed.search}`;
  let best: RobotsRule | undefined;
  for (const rule of rules) {
    if (!matches(rule.path, path)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}
