// 카드(worker)와 API(api)가 같은 값으로 그리는 것들.
import { and, eq } from 'drizzle-orm';
import { contacts, pickles, users, type DbExecutor, type peerProposals } from '@pickle/db';
import { ALIAS_CHARS, DELETED_USER_NAME, formatStartsAt, parsePeerAlias, type PeerRow } from '@pickle/protocol';
import { contactNames, identityKey } from '../contactNames.js';

/** 「시각」·「장소」·「메모」 줄은 서버가 저장한 값으로 만든다(명세 05 §5). 부탁은 그 줄 그대로다. */
export function proposalRows(p: Pick<typeof peerProposals.$inferSelect, 'kind' | 'startsAt' | 'place' | 'memo' | 'rows'>): PeerRow[] {
  if (p.kind === 'action') return p.rows ?? [];
  return [
    { label: '시각', value: formatStartsAt(p.startsAt!) },
    ...(p.place ? [{ label: '장소', value: p.place }] : []),
    ...(p.memo ? [{ label: '메모', value: p.memo }] : []),
  ];
}

/** `viewerId` 가 부르는 상대의 이름: 연락처 이름(`contactNames`), 없으면 상대 피클 이름, 그것도 못 쓰면 「연락처」+ID 끝 4자. */
export async function peerNameOf(db: DbExecutor, viewerId: string, otherId: string): Promise<string> {
  const [u] = await db.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, otherId));
  if (u?.deletedAt) return DELETED_USER_NAME;
  const [c] = await db.select({ id: contacts.id, alias: contacts.alias }).from(contacts).where(and(eq(contacts.userId, viewerId), eq(contacts.peerUserId, otherId)));
  if (c) return identityKey() ? (await contactNames(db, viewerId)).get(c.id)!.label : c.alias;
  const [p] = await db.select({ name: pickles.name, contactId: pickles.contactId }).from(pickles).where(eq(pickles.userId, otherId));
  return (p?.name ? parsePeerAlias(p.name) : null) ?? `연락처${p?.contactId?.slice(-4) ?? otherId.slice(-4)}`;
}

/** 상대가 정한 이름에서 허용하는 글자만 남긴 별명(명세 05 §7). 2자가 안 되면 「연락처」+ID 끝 4자. */
export function peerAlias(name: string | null, id: string): string {
  const kept = (name ?? '').replace(new RegExp(`[^${ALIAS_CHARS}]`, 'gu'), '').trim().slice(0, 20);
  return parsePeerAlias(kept) ?? `연락처${id.slice(-4)}`;
}

type Proposal = typeof peerProposals.$inferSelect;

/**
 * 이 사람에게 보이는 확인의 상태. 삭제·차단해 뺀 약속을 상대가 취소한 것은 알리지 않으므로, 이쪽에는 확정한 그대로 남는다(명세 05 §5).
 */
export function proposalStatusFor(p: Proposal, userId: string, side: 'requester' | 'responder'): Proposal['status'] {
  const hidden = side === 'requester' ? p.requesterHiddenAt : p.responderHiddenAt;
  return hidden && p.status === 'cancelled' && p.cancelledBy !== userId ? 'agreed' : p.status;
}

