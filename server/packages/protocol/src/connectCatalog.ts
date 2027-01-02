// 연결 화면의 갈래별 서비스 목록(명세 25 §2·§3)의 API 타입.
import type { ConnectProvider } from './connect.js';

/** 갈래. 거르기 단추의 차례다. */
export const CONNECT_CATALOG_CATEGORIES = ['travel', 'food', 'shopping', 'finance', 'living', 'health', 'culture', 'work'] as const;
export type ConnectCatalogCategory = (typeof CONNECT_CATALOG_CATEGORIES)[number];

/** 같은 서비스인 내 연결 하나. `id` 는 기본 연결 계정·MCP 서버·저장한 로그인의 것이다. */
export interface ConnectCatalogLink {
  kind: 'account' | 'mcp' | 'login';
  id: string;
}

export interface ConnectCatalogService {
  id: string;
  category: ConnectCatalogCategory;
  name: string;
  tagline: string;
  /** 그림 내용 해시의 앞 16자. 그림이 없으면 null 이다(`GET /v1/connect-catalog/{id}/icon`). */
  icon: string | null;
  provider: string | null;
  domain: string | null;
  builtin: ConnectProvider | null;
  linked: ConnectCatalogLink[];
  /** 아직 연결하지 않은 운영자 MCP 서버의 id. */
  connectable: string | null;
}

/** `GET /v1/connect-catalog`. 줄의 차례가 보이는 차례다. */
export interface ConnectCatalogResponse {
  services: ConnectCatalogService[];
}

/** `GET /v1/connect-catalog/{id}`. */
export interface ConnectCatalogDetail {
  intro: string;
  /** 셋. */
  examples: Array<{ user: string; doing: string; answer: string }>;
  /** 셋이나 넷. */
  abilities: Array<{ title: string; say: string }>;
}
