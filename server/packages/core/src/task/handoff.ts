// 대화 차례가 작업에 넘기는 것의 모양.
import type { ModelMessage } from 'ai';
import type { AgentCall } from '@pickle/agent';
import type { PhoneCallKind, PhoneSecret, PhoneTerms } from '@pickle/protocol';
import type { McpFind } from '../mcp/find.js';
import type { ResumeState } from './permission.js';

type Existing = { date?: string; time?: string; name?: string };

/** 카드에 붙는 처음 부탁의 값. */
export interface PhoneRequestValues {
  kind: PhoneCallKind;
  label: string;
  purpose: string;
  terms: PhoneTerms;
  existing: Existing | null;
  disclose: string[];
  /** 내 번호를 남겨 달라고 했다. 말하는 것은 카드의 스위치를 켠 때만이다. */
  leaveNumber: boolean;
  shareNumber: boolean;
  /** 통화에서 키패드로 누를 항목(명세 21 §9). */
  secrets?: PhoneSecret[];
}

/** 번호 찾기 작업이 `tasks.handoff` 에 들고 가는 것. */
export interface PhoneLookup {
  request: PhoneRequestValues;
  fromCallId: string | null;
  /** 정한 때에 찾는 번호. 열린 같은 카드는 닫고 새로 올린다. */
  replace?: boolean;
}

/** 대화 차례가 작업에 넘긴 것(`tasks.handoff`). */
export interface Handoff {
  /** 부탁 작업(명세 05 §8). 용건이 지워져도 제한은 남는다. 공급자는 첫 실행 때 주인의 것으로 정한다. */
  peer?: boolean;
  /** 대화 차례가 쓴 모델 공급자. 작업은 끝까지 이것만 쓴다. 비면 기본(Anthropic). */
  provider?: string;
  /** 모델 이력: 사용자 말 … 방금 모델이 도구를 부른 메시지까지. */
  messages: ModelMessage[];
  /** 아직 실행하지 않은 도구 호출. */
  calls: AgentCall[];
  /** 대화 차례의 모델 출력이 상한에 걸려 `calls` 의 입력이 잘려 있다. */
  truncated?: boolean;
  /** 대화 차례가 같은 응답에서 먼저 실행한 `set_*` 의 결과. */
  doneResults?: Array<{ call: AgentCall; ok: boolean; text: string }>;
  /** 대화 차례의 프롬프트에 넣은 확정한 약속(명세 05 §6). 작업은 부를 때마다 다시 읽는다. */
  appointments?: string[];
  /** 서버 작업이 `use_pc` 로 내 PC 에 옮겨 갈 때까지의 상태. */
  moved?: ResumeState['state'];
  /** 도중에 줄로 돌아간 작업의 마무리 표시: 이어 간 뒤에도 끝 상태가 같게 한다. 내 PC 로 옮길 때는 싣지 않는다. */
  marks?: { freeAnswer: boolean; changed: boolean; declined: boolean; gaveUp: boolean; cutOff: boolean; takeoverMissed: boolean };
  /** 번호 찾기 작업(명세 14 §6.2): 카드에 붙일 처음 부탁의 값. */
  phone?: PhoneLookup;
  /** MCP 주소 찾기 작업(명세 23 §3): 검색과 페이지 읽기만 한다. */
  find?: McpFind;
}
