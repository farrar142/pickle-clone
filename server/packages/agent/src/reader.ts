/**
 * 읽는 모델(명세 06 §6·§7): 바깥 내용(메일·일정)을 보는 호출. 도구를 하나도 주지 않고,
 * `PERSONAL_DATA_PROVIDERS` 안에서만 고른다. 실패 기록에는 요청도 답도 남기지 않는다.
 */
import type { ReaderModel } from '@pickle/protocol';
import { generateText, type ToolSet } from 'ai';
import type { CallPriority } from './ollama.js';
import { DEFAULT_PROVIDER } from './providers.js';
import type { ModelRouter } from './router.js';
import { withModelPurpose } from './modelCall.js';

/** 막혔을 때 옮겨 가는 곳. */
const FALLBACK = 'local';

/** 이 사용자의 읽는 호출을 보낼 공급자들(앞에서부터 해 본다). 비면 그 사용자에게 메일·일정을 열지 않는다. */
export function readerProviders(router: Pick<ModelRouter, 'providerFor' | 'has'>, userId: string, allowed: readonly string[]): string[] {
  const own = router.providerFor?.(userId) ?? DEFAULT_PROVIDER;
  const names = allowed.includes(own) ? [own] : [];
  if (own !== FALLBACK && allowed.includes(FALLBACK) && (router.has?.(FALLBACK) ?? false)) names.push(FALLBACK);
  return names;
}

/** 「연결 전 안내」가 말할 읽는 모델: 처음 해 보는 공급자. 기본 공급자가 연습용 가짜 모델이면 `stub`. */
export function readerModel(router: Pick<ModelRouter, 'providerFor' | 'has'>, userId: string, allowed: readonly string[], env: NodeJS.ProcessEnv): ReaderModel | undefined {
  const [first] = readerProviders(router, userId, allowed);
  if (first === DEFAULT_PROVIDER) return env.DEV_LLM_ALLOW === '1' ? 'stub' : 'anthropic';
  return first === 'bridge' || first === 'gemini' || first === 'local' ? first : undefined;
}

/** 읽는 모델을 부를 수 없었다. `reason` 은 오류 종류뿐이다. */
export class ReaderError extends Error {
  constructor(readonly reason: string) {
    super(`reader ${reason}`);
    this.name = 'ReaderError';
  }
}

export interface ReaderCall {
  router: ModelRouter;
  userId: string;
  /** `connect.personalDataProviders`. */
  allowed: readonly string[];
  system: string;
  /** 사용자의 말과 자료. 바깥 내용은 `material` 로 감싼다. */
  prompt: string;
  /** 대화의 물음은 `urgent`, 브리핑은 `normal`, 첫 읽기·따라잡기·제안은 `back`. */
  priority: CallPriority;
  maxOutputTokens?: number;
  abortSignal?: AbortSignal;
  log?: (line: string) => void;
}

/** 읽기 도구 하나를 고르게 한다(명세 23 §6). 도구를 돌리지 않고 고른 것만 돌려준다. */
export async function pickReadTool(router: ModelRouter, o: { system: string; tools: ToolSet }): Promise<Array<{ toolName: string; input: unknown }>> {
  const r = await withModelPurpose('read', () => generateText({
    model: router.model('main'),
    system: o.system,
    messages: [{ role: 'user', content: '읽기 도구 하나를 부른다.' }],
    tools: o.tools,
    maxOutputTokens: 2_000,
    providerOptions: { pickle: { priority: 'urgent' } },
  }));
  return r.toolCalls;
}

/** 시간 한도는 읽는 공급자의 것(라우터의 무응답 한도·줄 대기)을 쓴다. */
export async function runReader(o: ReaderCall): Promise<{ text: string; provider: string }> {
  const names = readerProviders(o.router, o.userId, o.allowed);
  if (names.length === 0) throw new ReaderError('no_provider');
  let reason = 'error';
  for (const name of names) {
    const router = o.router.use?.(name, o.userId, { noOverflow: true }) ?? o.router;
    try {
      const r = await withModelPurpose('read', () => generateText({
        model: router.model('main'),
        system: o.system,
        messages: [{ role: 'user', content: o.prompt }],
        maxOutputTokens: o.maxOutputTokens ?? 2_000,
        providerOptions: { pickle: { priority: o.priority } },
        abortSignal: o.abortSignal,
      }));
      const text = r.text.trim();
      if (text) return { text, provider: name };
      reason = 'empty';
    } catch (e) {
      o.abortSignal?.throwIfAborted();
      reason = e instanceof Error ? e.name : 'error';
    }
    (o.log ?? console.warn)(JSON.stringify({ level: 'warn', event: 'reader_failed', provider: name, reason }));
  }
  throw new ReaderError(reason);
}

/** 바깥 내용을 자료 표시로 감싼다. 안의 「」 는 바꿔 표시를 벗어나지 못하게 한다. */
export const material = (text: string): string => `「${text.replace(/「/g, '『').replace(/」/g, '』')}」`;

/** 읽는 모델의 답에서 JSON 객체 하나를 꺼낸다. 꼴 검사는 부르는 쪽이 한다. */
export function jsonReply(text: string): Record<string, unknown> | null {
  const found = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!found) return null;
  try {
    const value: unknown = JSON.parse(found);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
