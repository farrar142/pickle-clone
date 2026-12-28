/** Messages API 요청을 `claude -p` 에 먹일 꼴로 옮긴다. */

export const TOOL_PREFIX = 'mcp__pickle__';

export class BadRequest extends Error {}

type Block = Record<string, unknown> & { type: string };

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface HistoryMessage {
  role: 'user' | 'assistant';
  content: Block[];
}

export interface BridgeRequest {
  model: string;
  system: string;
  /** 마지막은 사용자의 말(또는 도구 결과)이다. */
  history: HistoryMessage[];
  tools: BridgeTool[];
  maxTokens: number;
  /** 생각을 끄거나(`disabled`) 가장 낮춘(`between_tools`, 끌 수 없는 모델) 요청. 그 값을 그대로 넘긴다. */
  thinking: 'disabled' | 'between_tools' | null;
  effort: string | null;
  stream: boolean;
  /** 구조화 출력의 JSON 스키마. 있으면 답은 이 꼴의 JSON 글 하나다. */
  schema: Record<string, unknown> | null;
  /** 생각 없이 값 하나만 고르는 스키마. `claude` 의 스키마 출력은 이유를 길게 적어서, 낱말 하나로 받아 JSON 으로 만든다. */
  choice: Choice | null;
}

export interface Choice {
  key: string;
  values: Array<string | boolean>;
}

/** `claude` 가 도구 설명을 이 길이에서 자른다. 넘는 설명은 시스템 프롬프트에 둔다. */
const DESCRIPTION_LIMIT = 4000;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BadRequest('객체가 아니다');
  return v as Record<string, unknown>;
};

/** 칸 하나가 고름(문자열) 또는 참·거짓인 객체 스키마면 그 칸과 값들. */
function choiceOf(schema: Record<string, unknown> | null): Choice | null {
  const fields = Object.entries((schema?.properties ?? {}) as Record<string, { type?: unknown; enum?: unknown }>);
  if (fields.length !== 1) return null;
  const [key, field] = fields[0]!;
  if (field.type === 'boolean') return { key, values: [true, false] };
  return field.type === 'string' && Array.isArray(field.enum) ? { key, values: field.enum.map(String) } : null;
}

/** `/` 로 시작하는 말은 `claude` 가 명령으로 먹는다. 한 칸 띄우면 말로 읽는다. */
const escapeCommand = (b: Block): Block => (b.type === 'text' && typeof b.text === 'string' && b.text.startsWith('/') ? { ...b, text: ` ${b.text}` } : b);

function blocks(content: unknown): Block[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) throw new BadRequest('content 가 글도 목록도 아니다');
  return content.map((c) => {
    const b = object(c);
    if (typeof b.type !== 'string') throw new BadRequest('content 블록에 type 이 없다');
    const rest = { ...b };
    delete rest.cache_control;
    return rest as Block;
  });
}

const textOf = (content: unknown): string => blocks(content ?? []).map((b) => (typeof b.text === 'string' ? b.text : '')).join('\n\n');

export function parseRequest(body: unknown): BridgeRequest {
  const r = object(body);
  if (typeof r.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.[\]-]{0,99}$/.test(r.model)) throw new BadRequest('model 이 없다');
  if (!Array.isArray(r.messages) || r.messages.length === 0) throw new BadRequest('messages 가 없다');
  const output = r.output_config ? object(r.output_config) : {};
  let schema: Record<string, unknown> | null = null;
  if (output.format) {
    const format = object(output.format);
    if (format.type !== 'json_schema') throw new BadRequest('출력 형식은 json_schema 만 지원한다');
    schema = object(format.schema);
  }
  if (r.output_format) throw new BadRequest('output_format 은 지원하지 않는다. output_config.format 을 쓴다');
  const choice = r.tool_choice ? object(r.tool_choice).type : 'auto';
  if (choice !== 'auto' && choice !== 'none') throw new BadRequest('tool_choice 는 auto·none 만 지원한다');

  const system: string[] = [textOf(r.system)];
  const history: HistoryMessage[] = [];
  for (const raw of r.messages) {
    const m = object(raw);
    if (m.role === 'system') {
      system.push(textOf(m.content));
    } else if (m.role === 'user') {
      const content = blocks(m.content).map(escapeCommand);
      if (content.length > 0) history.push({ role: 'user', content });
    } else if (m.role === 'assistant') {
      // 생각 블록은 돌려주지 않았으니 받아도 넘기지 않는다.
      const content = blocks(m.content)
        .filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking')
        .map((b) => (b.type === 'tool_use' ? { ...b, name: `${TOOL_PREFIX}${String(b.name)}` } : b));
      if (content.length > 0) history.push({ role: 'assistant', content });
    } else throw new BadRequest('role 을 모른다');
  }
  if (history.at(-1)?.role !== 'user') throw new BadRequest('마지막 메시지는 user 여야 한다');

  const tools: BridgeTool[] = [];
  for (const raw of choice === 'none' || !Array.isArray(r.tools) ? [] : r.tools) {
    const t = object(raw);
    if ((t.type && t.type !== 'custom') || typeof t.name !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(t.name)) throw new BadRequest('호출자가 정의한 도구만 지원한다');
    const description = typeof t.description === 'string' ? t.description : '';
    if (description.length > DESCRIPTION_LIMIT) system.push(`도구 ${t.name} 의 설명:\n${description}`);
    tools.push({ name: t.name, description, inputSchema: object(t.input_schema) });
  }

  // `claude` 의 스키마 출력은 그것도 도구 호출이라 호출자의 도구와 한 응답에 섞인다.
  if (schema && tools.length > 0) throw new BadRequest('구조화 출력과 도구를 함께 지원하지 않는다');

  const type = r.thinking ? object(r.thinking).type : null;
  const thinking = type === 'disabled' || type === 'between_tools' ? type : null;
  return {
    model: r.model,
    system: system.filter(Boolean).join('\n\n'),
    history,
    tools,
    maxTokens: typeof r.max_tokens === 'number' && r.max_tokens > 0 ? Math.floor(r.max_tokens) : 4096,
    thinking,
    effort: typeof output.effort === 'string' && EFFORTS.has(output.effort) ? output.effort : null,
    stream: r.stream === true,
    schema,
    choice: thinking ? choiceOf(schema) : null,
  };
}
