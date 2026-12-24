/**
 * 넣은 모델 열쇠가 맞는지 확인한다(`keys-check`, docs/keys.md). 값은 어디에도 찍지 않는다 — 까닭에는 상태 코드와 정해 둔 말만 담는다.
 * 열쇠를 받는 기능이 셀프 서버에 늘면 여기에 한 항목을 더한다.
 */
import { DEFAULT_MODEL_MAIN, loadLlmConfig } from './config.js';
import { DEFAULT_LOCAL_MODEL } from './ollama.js';

export type KeyState = 'ok' | 'fail' | 'unset';

export interface KeyResult {
  name: string;
  state: KeyState;
  detail?: string;
}

type Env = NodeJS.ProcessEnv;
type Outcome = { ok: true; detail?: string } | { ok: false; detail: string };

/** 「1분 안에」: 항목은 함께 돌고 하나가 이만큼에서 끊긴다. */
const TIMEOUT_MS = 45_000;
const get = (env: Env, key: string) => (env[key] ?? '').trim();
const trimSlash = (url: string) => url.replace(/\/+$/, '');

const reason = (status: number): string =>
  status === 401 || status === 403 ? `열쇠를 받아 주지 않는다(${status})` : status === 429 ? '사용 한도에 걸렸다(429)' : `응답이 ${status}`;
const fromStatus = (status: number): Outcome => (status >= 200 && status < 300 ? { ok: true } : { ok: false, detail: reason(status) });

interface Check {
  name: string;
  /** 넣지 않았으면 null. */
  run(env: Env): null | ((fetcher: typeof fetch, signal: AbortSignal) => Promise<Outcome>);
}

const CHECKS: readonly Check[] = [
  {
    name: 'Anthropic API 키',
    run(env) {
      const llm = loadLlmConfig(env);
      if (llm.auth.kind !== 'api_key') return null;
      const { apiKey } = llm.auth;
      // 연습용(dev-llm)은 가짜라 확인할 열쇠가 없다.
      if (get(env, 'DEV_LLM_ALLOW') === '1') return async () => ({ ok: true, detail: '연습용 가짜 모델' });
      return async (fetcher, signal) => {
        const res = await fetcher(`${trimSlash(llm.baseUrl ?? 'https://api.anthropic.com/v1')}/models`, { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, signal });
        return fromStatus(res.status);
      };
    },
  },
  {
    name: '내 Claude 구독(모델 다리)',
    run(env) {
      const url = trimSlash(get(env, 'MODEL_BRIDGE_URL'));
      const token = get(env, 'MODEL_BRIDGE_TOKEN');
      if (!url) return null;
      return async (fetcher, signal) => {
        // 실제로 한 번 부른다(구독 사용량이 아주 조금 든다).
        const res = await fetcher(`${url}/v1/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': token },
          body: JSON.stringify({ model: get(env, 'MODEL_MAIN') || DEFAULT_MODEL_MAIN, max_tokens: 16, messages: [{ role: 'user', content: '안녕' }] }),
          signal,
        });
        return fromStatus(res.status);
      };
    },
  },
  {
    name: '로컬 모델(Ollama)',
    run(env) {
      const url = trimSlash(get(env, 'LOCAL_MODEL_URL'));
      if (!url) return null;
      return async (fetcher, signal) => {
        const res = await fetcher(`${url}/api/tags`, { signal });
        if (!res.ok) return fromStatus(res.status);
        const have = ((await res.json()) as { models?: Array<{ name: string }> }).models?.map((m) => m.name) ?? [];
        const wanted = [get(env, 'LOCAL_MODEL_MAIN'), get(env, 'LOCAL_MODEL_LIGHT')].map((m) => m || DEFAULT_LOCAL_MODEL);
        const missing = [...new Set(wanted.filter((w) => !have.includes(w) && !have.includes(`${w}:latest`)))];
        return missing.length === 0 ? { ok: true } : { ok: false, detail: `받아 두지 않은 모델: ${missing.join(', ')}` };
      };
    },
  },
  {
    name: 'Gemini API 키',
    run(env) {
      const key = get(env, 'GEMINI_API_KEY');
      if (!key) return null;
      return async (fetcher, signal) => {
        const res = await fetcher('https://generativelanguage.googleapis.com/v1beta/models', { headers: { 'x-goog-api-key': key }, signal });
        // 틀린 키에 400 을 준다.
        return res.status === 400 ? { ok: false, detail: '열쇠를 받아 주지 않는다(400)' } : fromStatus(res.status);
      };
    },
  },
];

export async function checkKeys(env: Env = process.env, fetcher: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<KeyResult[]> {
  return Promise.all(
    CHECKS.map(async ({ name, run }): Promise<KeyResult> => {
      const probe = run(env);
      if (!probe) return { name, state: 'unset' };
      try {
        const outcome = await probe(fetcher, AbortSignal.timeout(timeoutMs));
        return { name, state: outcome.ok ? 'ok' : 'fail', ...(outcome.detail ? { detail: outcome.detail } : {}) };
      } catch {
        // 오류 글에는 주소(경로의 토큰)가 섞일 수 있어 옮기지 않는다.
        return { name, state: 'fail', detail: '닿지 않는다(주소와 네트워크를 확인)' };
      }
    }),
  );
}

const LABEL: Record<KeyState, string> = { ok: '됨', fail: '안 됨', unset: '안 넣음' };

export const formatKeys = (results: readonly KeyResult[]): string[] => results.map((r) => `${LABEL[r.state]}\t${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
