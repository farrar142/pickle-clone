// 상대와 말하는 피클의 휴대폰 데이터 읽기(명세 21 §16.10·§16.31): 주인이 「공개 범위에 따라」로 둔 종류만.
import { and, eq } from 'drizzle-orm';
import { phoneShares, type Db } from '@pickle/db';
import { phoneKinds } from '@pickle/events';
import { PHONE_READ_KINDS, type PhoneReadKind, type PhoneShareKind } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';
import { PHONE_KIND_NAMES, phoneLines, readPhone } from '../connect/phoneData.js';
import type { PeerApp, PeerApps } from '../mcp/peer.js';

export async function isPhoneShared(db: Db, userId: string, kind: PhoneShareKind): Promise<boolean> {
  const [row] = await db.select({ kind: phoneShares.kind }).from(phoneShares).where(and(eq(phoneShares.userId, userId), eq(phoneShares.kind, kind))).limit(1);
  return !!row;
}

const toolName = (kind: PhoneReadKind) => `mcp__phone__${kind}`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 종류 하나가 앱 하나처럼 보인다. 사진은 목록만 읽고 가져오지 않는다. */
export function peerPhoneData(deps: FeatureDeps): PeerApps {
  /** 부를 때마다 다시 읽는다. */
  async function open(userId: string): Promise<PhoneReadKind[]> {
    const on = await phoneKinds(deps.db, userId);
    const shared = new Set((await deps.db.select({ kind: phoneShares.kind }).from(phoneShares).where(eq(phoneShares.userId, userId))).map((r) => r.kind));
    return PHONE_READ_KINDS.filter((k) => on.has(k) && shared.has(k));
  }
  return {
    async list(userId): Promise<PeerApp[]> {
      return (await open(userId)).map((kind) => ({
        name: PHONE_KIND_NAMES[kind],
        ...(kind === 'steps' ? { category: 'health' as const } : {}),
        tools: [
          {
            name: toolName(kind),
            description: `주인의 휴대폰 ${PHONE_KIND_NAMES[kind]}을 읽는다.`,
            inputSchema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } }, additionalProperties: false },
          },
        ],
      }));
    },
    async call(userId, tool, args) {
      const kind = (await open(userId)).find((k) => toolName(k) === tool);
      if (!kind) return null;
      const i = (args ?? {}) as { from?: unknown; to?: unknown };
      const date = (v: unknown) => (typeof v === 'string' && DATE.test(v) ? v : undefined);
      const got = await readPhone(deps, userId, kind, { from: date(i.from), to: date(i.to) });
      return got.status === 'done' ? phoneLines(kind, got.items).join('\n') : '(읽지 못했습니다)';
    },
  };
}

/** 여럿을 하나로. 도구를 가진 쪽이 부른다. */
export function joinPeerApps(...all: PeerApps[]): PeerApps {
  return {
    list: async (userId) => (await Promise.all(all.map((a) => a.list(userId)))).flat(),
    async call(userId, tool, args, sources) {
      for (const a of all) {
        const out = await a.call(userId, tool, args, sources);
        if (out !== null) return out;
      }
      return null;
    },
  };
}
