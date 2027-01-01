/** 도구 이름. 에이전트 루프와 단계 기록이 같은 값을 쓴다. */
export const COMPUTER_TOOLS = ['browser_open', 'browser_click', 'browser_type', 'browser_read', 'browser_screenshot', 'browser_upload', 'browser_download', 'file_write'] as const;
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
    const u = new URL(rawUrl);
    // chrome-error://chromewebdata 같은 브라우저 내부 페이지는 사이트가 아니다.
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

export interface LabelContext {
  /** 도구를 부른 뒤(또는 읽는 시점)의 페이지 주소. `browser_read` 가 어느 사이트를 읽었는지 말할 때 쓴다. */
  pageUrl?: string | null;
  /** 단계가 실패했다(`ok:false`) — 「읽었어요」라고 말하지 않는다. */
  failed?: boolean;
  /** 누른 것의 이름([buttonName] 을 지난 것). 모르거나 적으면 안 되면 비운다. */
  button?: string | null;
}

/** 이름이 긴 것은 버튼이 아니라 글 덩어리다. */
const BUTTON_NAME_LIMIT = 30;

/**
 * 누른 요소의 접근성 줄(`- button "결제하기"`)에서 단계에 적을 이름. 버튼·링크·메뉴만 적는다.
 * 개인 정보가 섞였을 수 있는 이름(메일 주소, 네 자리 넘는 번호, 「…님」, 이 작업에서 입력한 값)은 적지 않는다.
 */
export function buttonName(aria: string, typed: Iterable<string>): string | null {
  const quoted = /^- (?:button|link|menuitem) ("(?:[^"\\]|\\.)*")/.exec(aria)?.[1];
  if (!quoted) return null;
  let name: string;
  try {
    name = (JSON.parse(quoted) as string).replace(/\s+/g, ' ').trim();
  } catch {
    return null;
  }
  if (!name || name.length > BUTTON_NAME_LIMIT || /@|\d{4}|\d[- ]\d{3}|[*•●]|\S님/.test(name)) return null;
  const flat = name.toLowerCase();
  for (const value of typed) {
    const v = value.trim().toLowerCase();
    if (v.length >= 2 && flat.includes(v)) return null;
  }
  return name;
}

/**
 * 단계 `label`(명세 §9). 카드의 현재 단계 줄에 그대로 나온다.
 * 열기·읽기는 「{사이트} 페이지를 읽었어요」, 검색 주소를 연 것은 「“{검색어}” 검색을 했어요」(받침에 따라 달라지는 조사를 피한 문형),
 * 실패한 열기·읽기는 「… 열지 못했어요」, 파일 쓰기는 「{파일명} 파일을 썼어요」(실패하면 「… 쓰지 못했어요」),
 * 그 밖의 도구 단계도 한국어다(모델이 준 글은 쓰지 않는다 — #269).
 */
export function stepLabel(tool: string, input: unknown, ctx: LabelContext = {}): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  switch (tool) {
    case 'browser_open': {
      const url = typeof i.url === 'string' ? i.url : '';
      const q = naverSearchQuery(url);
      if (q) return ctx.failed ? `“${q}” 검색을 하지 못했어요` : `“${q}” 검색을 했어요`;
      const site = siteName(url);
      if (ctx.failed) return site ? `${site} 페이지를 열지 못했어요` : '웹 페이지를 열지 못했어요';
      return site ? `${site} 페이지를 읽었어요` : '웹 페이지를 열었어요';
    }
    case 'browser_read': {
      const q = ctx.pageUrl && !ctx.failed ? naverSearchQuery(ctx.pageUrl) : null;
      if (q) return `“${q}” 검색을 했어요`;
      const site = siteName(ctx.pageUrl);
      if (ctx.failed) return site ? `${site} 페이지를 읽지 못했어요` : '페이지를 읽지 못했어요';
      return site ? `${site} 페이지를 읽었어요` : '페이지를 읽었어요';
    }
    case 'get_weather':
      return ctx.failed ? '날씨를 확인하지 못했어요' : '날씨를 확인했어요';
    case 'find_route':
      return ctx.failed ? '길을 찾지 못했어요' : '길을 찾았어요';
    case 'get_traffic':
      return ctx.failed ? '교통을 확인하지 못했어요' : '교통을 확인했어요';
    case 'get_my_location':
      return ctx.failed ? '지금 위치를 확인하지 못했어요' : '지금 위치를 확인했어요';
    case 'make_image':
      return ctx.failed ? '그림을 만들지 못했어요' : '그림을 만들었어요';
    case 'edit_image':
      return ctx.failed ? '그림을 고치지 못했어요' : '그림을 고쳤어요';
    case 'list_images':
      return ctx.failed ? '그림을 찾지 못했어요' : '보관함의 그림을 찾았어요';
    case 'file_write': {
      const p = typeof i.path === 'string' ? i.path : '';
      const name = p.split('/').filter(Boolean).at(-1);
      if (ctx.failed) return name ? `${name} 파일을 쓰지 못했어요` : '파일을 쓰지 못했어요';
      if (i.append === true) return name ? `${name} 파일에 이어 썼어요` : '파일에 이어 썼어요';
      return name ? `${name} 파일을 썼어요` : '파일을 썼어요';
    }
    case 'make_document':
    case 'append_document':
      return ctx.failed ? '문서를 만들지 못했어요' : '문서를 만들었어요';
    case 'edit_document':
      return ctx.failed ? '문서를 고치지 못했어요' : '문서를 고쳤어요';
    case 'find_drive_files':
      return ctx.failed ? '드라이브에서 찾지 못했어요' : '드라이브에서 찾았어요';
    case 'read_drive_file':
      return ctx.failed ? '드라이브 파일을 읽지 못했어요' : '드라이브 파일을 읽었어요';
    case 'upload_drive_file':
      return ctx.failed ? '드라이브에 올리지 못했어요' : '드라이브에 올렸어요';
    case 'edit_drive_file':
      return ctx.failed ? '드라이브 문서를 고치지 못했어요' : '드라이브 문서를 고쳤어요';
    case 'read_document':
      return ctx.failed ? '문서를 읽지 못했어요' : '문서를 읽었어요';
    case 'browser_click':
      if (ctx.failed) return '페이지의 버튼을 누르지 못했어요';
      return ctx.button ? `「${ctx.button}」 버튼을 눌렀어요` : '페이지의 버튼을 눌렀어요';
    case 'browser_type':
      if (ctx.failed) return '입력칸에 입력하지 못했어요';
      return i.submit ? '입력하고 보냈어요' : '입력칸에 입력했어요';
    case 'browser_screenshot':
      if (i.send === true) return ctx.failed ? '화면을 보내지 못했어요' : '화면을 찍어 보냈어요';
      return ctx.failed ? '화면을 찍지 못했어요' : '화면을 찍었어요';
    case 'browser_upload':
      return ctx.failed ? '파일을 올리지 못했어요' : '파일을 올렸어요';
    case 'browser_download':
      return ctx.failed ? '파일을 내려받지 못했어요' : '파일을 내려받았어요';
    default:
      return '요청한 동작을 하지 못했어요';
  }
}
