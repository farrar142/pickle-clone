import { jsonSchema, tool, type ToolSet } from 'ai';

/** 컴퓨터 도구 6종의 이름(명세 §9). 실행은 worker 의 컴퓨터가 한다 — 여기서는 모델에 보일 정의만 둔다. */
export const COMPUTER_TOOL_NAMES = ['browser_open', 'browser_click', 'browser_type', 'browser_read', 'browser_screenshot', 'file_write'] as const;
export type ComputerToolName = (typeof COMPUTER_TOOL_NAMES)[number];

export const isComputerToolName = (name: string): name is ComputerToolName => (COMPUTER_TOOL_NAMES as readonly string[]).includes(name);

export const obj = (properties: Record<string, unknown>, required: string[]) => jsonSchema<Record<string, unknown>>({ type: 'object', properties, required, additionalProperties: false } as never);

/**
 * 모델에 보이는 도구 정의. `execute` 가 없어서 모델이 부르면 호출만 돌아오고, 실행은 부르는 쪽이 한다
 * (대화 차례는 첫 호출에서 끝나고 작업이 이어받는다).
 */
export function computerToolSet(): ToolSet {
  return {
    browser_open: tool({
      description: '브라우저에서 URL 을 연다. 검색은 네이버 검색 주소(https://search.naver.com/search.naver?query=검색어)를 열어서 한다.',
      inputSchema: obj({ url: { type: 'string', description: 'http 또는 https 주소' } }, ['url']),
    }),
    browser_read: tool({
      description: '지금 페이지의 접근성 트리를 ref 와 함께 읽는다. 클릭·입력할 ref 는 이 결과에서 고른다.',
      inputSchema: obj({ scope: { type: 'string', description: '읽을 범위(선택)' } }, []),
    }),
    browser_click: tool({
      description: 'browser_read 결과의 ref 로 요소를 클릭한다.',
      inputSchema: obj({ ref: { type: 'string' } }, ['ref']),
    }),
    browser_type: tool({
      description: 'browser_read 결과의 ref 입력칸에 글을 쓴다. submit 이 true 면 Enter 를 누른다.',
      inputSchema: obj({ ref: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } }, ['ref', 'text']),
    }),
    browser_screenshot: tool({
      description: '지금 페이지의 스크린샷을 이미지로 받는다.',
      inputSchema: obj({}, []),
    }),
    file_write: tool({
      description:
        '작업 폴더(/workspace/tasks/{작업 id}/)에 파일을 쓴다. path 는 그 폴더 안의 상대 경로(예: 결과.md). 한 번에 4,000자 안쪽으로 쓰고, 긴 문서는 같은 path 에 append: true 로 이어 쓴다. 한 응답에 file_write 는 하나만 부른다. 웹 페이지를 만들어 달라면 .html 로 쓴다(스크립트와 바깥 그림·글꼴은 동작하지 않는다).',
      inputSchema: obj({ path: { type: 'string' }, content: { type: 'string' }, append: { type: 'boolean', description: 'true 면 파일 끝에 이어 쓴다(기본은 새로 쓰기)' } }, ['path', 'content']),
    }),
  };
}
