/** 도구 이름. 에이전트 루프와 단계 기록이 같은 값을 쓴다. */
export const COMPUTER_TOOLS = ['browser_open', 'browser_click', 'browser_type', 'browser_read', 'browser_screenshot', 'file_write'] as const;
export type ComputerToolName = (typeof COMPUTER_TOOLS)[number];

export const isComputerTool = (name: string): name is ComputerToolName => (COMPUTER_TOOLS as readonly string[]).includes(name);

/** Naver 검색 주소이면 검색어를, 아니면 null. */
export function naverSearchQuery(rawUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host !== 'search.naver.com' && !host.endsWith('.search.naver.com')) return null;
  if (u.pathname !== '/search.naver') return null;
  const q = u.searchParams.get('query')?.trim();
  return q ? q : null;
}

/** 읽은 사이트를 부르는 이름: 호스트에서 `www.` 를 뗀다. */
export function siteName(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

export interface LabelContext {
  /** 도구를 부른 뒤(또는 읽는 시점)의 페이지 주소. `browser_read` 가 어느 사이트를 읽었는지 말할 때 쓴다. */
  pageUrl?: string | null;
}

/**
 * 단계 `label`(명세 §9). 카드의 현재 단계 줄에 그대로 나온다.
 * 열기·읽기는 「{사이트}를 읽었어요」, 검색 주소를 연 것은 「“{검색어}”을 검색했어요」, 파일 쓰기는 「{파일명} 파일을 썼어요」,
 * 그 밖의 도구 단계는 영어 문장.
 */
export function stepLabel(tool: string, input: unknown, ctx: LabelContext = {}): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  switch (tool) {
    case 'browser_open': {
      const url = typeof i.url === 'string' ? i.url : '';
      const q = naverSearchQuery(url);
      if (q) return `“${q}”을 검색했어요`;
      const site = siteName(url);
      return site ? `${site}를 읽었어요` : 'Opened a web page';
    }
    case 'browser_read': {
      const q = ctx.pageUrl ? naverSearchQuery(ctx.pageUrl) : null;
      if (q) return `“${q}”을 검색했어요`;
      const site = siteName(ctx.pageUrl);
      return site ? `${site}를 읽었어요` : 'Read the page';
    }
    case 'file_write': {
      const p = typeof i.path === 'string' ? i.path : '';
      const name = p.split('/').filter(Boolean).at(-1);
      return name ? `${name} 파일을 썼어요` : 'Wrote a file';
    }
    case 'browser_click':
      return 'Clicked an element on the page';
    case 'browser_type':
      return i.submit ? 'Typed text and submitted it' : 'Typed text into a field';
    case 'browser_screenshot':
      return 'Took a screenshot of the page';
    default:
      return `Ran ${tool}`;
  }
}
