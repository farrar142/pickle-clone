// 글 채팅 차례의 MCP 도구 하나(또는 한 묶음). 정의·안내문·실행을 한 파일에 둔다.
// 새 도구는 이 폴더에 파일을 더하고 `tools.ts` 의 `CHAT_ITEMS` 에 한 줄을 더한다.
import type { ToolSet } from 'ai';
import type { AgentCall } from '@pickle/agent';
import type { ChatToolContext, ChatToolResult, FeatureDeps } from '../../base/feature.js';
import type { McpEntry } from '../calls.js';
import type { McpFetch } from '../client.js';
import type { GuardOptions } from '../fetch.js';
import type { McpServerConfig, McpSettings } from '../servers.js';

/** 이번 차례의 MCP 사정. 항목들이 함께 읽는다. */
export interface McpTurn {
  deps: FeatureDeps;
  ctx: ChatToolContext;
  settings: McpSettings;
  /** 이번 차례에 쓸 수 있는 연결한 서버의 도구. */
  entries: McpEntry[];
  /** 목록에 있는 서비스와 상태(`연결됨`·`다시 연결해야 함`·`연결 안 됨`). */
  services: Array<{ server: McpServerConfig; state: string }>;
  /** 사용자가 서버를 더하고 지울 수 있다. */
  adds: boolean;
  /** 작업 컴퓨터가 있다. 없으면 카드 없이 쓰는 읽기 도구만 준다. */
  computer: boolean;
  /** 이번 말에 주소가 있다. */
  offers: boolean;
  fetchFor(server: McpServerConfig): McpFetch;
  guardOf(server: McpServerConfig): GuardOptions;
}

export interface McpChatItem {
  tools?: ToolSet;
  guides?: string[];
  /** 허락이 필요해 여기서 실행하지 않고 작업으로 넘긴다. */
  handsOff?(call: AgentCall): boolean;
  run?(call: AgentCall): Promise<ChatToolResult>;
}

/** 이번 차례에 줄 것이 없으면 null. */
export type McpChatItemMaker = (turn: McpTurn) => McpChatItem | null | Promise<McpChatItem | null>;
