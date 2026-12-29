// 연락처 그룹 `/v1/groups`(§9). 상대는 모른다. 연락처를 지우거나 차단하면 FK 로 그룹에서 빠진다.
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { contactGroupMembers, contactGroups, contacts, users, type DbExecutor } from '@pickle/db';
import { publishEvent } from '@pickle/events';
import { GROUP_NAME_MAX, GROUPS_MAX, type ContactGroupDto, type ContactGroupsResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEMBERS_MAX = 500;

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

export function parseGroupName(input: unknown): string {
  const name = typeof input === 'string' ? input.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (!name || [...name].length > GROUP_NAME_MAX || name.includes('\0')) {
    throw new ApiError(400, 'group_name_invalid', `그룹 이름은 1~${GROUP_NAME_MAX}자로 정해 주세요.`);
  }
  return name;
}

/** 모두 내 연락처여야 한다. 하나라도 아니면 404. */
export async function ownContactIds(tx: DbExecutor, userId: string, input: unknown): Promise<string[]> {
  if (!Array.isArray(input) || input.length > MEMBERS_MAX || !input.every((v) => typeof v === 'string' && UUID.test(v))) throw invalid();
  const ids = [...new Set((input as string[]).map((v) => v.toLowerCase()))];
  if (ids.length) {
    const rows = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, userId), inArray(contacts.id, ids))).for('share');
    if (rows.length !== ids.length) throw notFound();
  }
  return ids;
}

async function groupsOf(db: DbExecutor, userId: string, id?: string): Promise<ContactGroupDto[]> {
  const rows = await db
    .select({ id: contactGroups.id, name: contactGroups.name, contactId: contactGroupMembers.contactId })
    .from(contactGroups)
    .leftJoin(contactGroupMembers, eq(contactGroupMembers.groupId, contactGroups.id))
    .where(and(eq(contactGroups.userId, userId), id ? eq(contactGroups.id, id) : undefined))
    .orderBy(asc(contactGroups.createdAt), asc(contactGroups.id), asc(contactGroupMembers.contactId));
  const groups = new Map<string, ContactGroupDto>();
  for (const r of rows) {
    const group = groups.get(r.id) ?? { id: r.id, name: r.name, contactIds: [] };
    if (r.contactId) group.contactIds.push(r.contactId);
    groups.set(r.id, group);
  }
  return [...groups.values()];
}

export function registerGroupRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;
  const auth = requireAuth(ctx);

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string) => Promise<unknown>;
  const route = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, handler: Handler) =>
    app.route({
      method,
      url,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await handler(req, reply, req.auth!.userId);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });

  const changed = (userId: string) => publishEvent(db, redis, userId, 'contacts.changed', {});
  const body = (req: FastifyRequest) => (typeof req.body === 'object' && req.body ? (req.body as Record<string, unknown>) : {});
  const idOf = (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound();
    return id;
  };

  /** 사용자 행을 잠가 같은 사람의 쓰기가 줄 서게 한다(개수와 이름 겹침). */
  const locked = <T>(userId: string, work: (tx: DbExecutor) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
      return work(tx);
    });
  const checkName = async (tx: DbExecutor, userId: string, name: string, self?: string) => {
    const [same] = await tx.select({ id: contactGroups.id }).from(contactGroups).where(and(eq(contactGroups.userId, userId), eq(contactGroups.name, name)));
    if (same && same.id !== self) throw new ApiError(409, 'group_exists', '같은 이름의 그룹이 있어요.');
  };

  route('GET', '/v1/groups', async (_req, _reply, userId): Promise<ContactGroupsResponse> => ({ groups: await groupsOf(db, userId) }));

  route('POST', '/v1/groups', async (req, reply, userId) => {
    const name = parseGroupName(body(req).name);
    const id = await locked(userId, async (tx) => {
      await checkName(tx, userId, name);
      const mine = await tx.select({ id: contactGroups.id }).from(contactGroups).where(eq(contactGroups.userId, userId));
      if (mine.length >= GROUPS_MAX) throw new ApiError(409, 'group_full', `그룹은 ${GROUPS_MAX}개까지 만들 수 있어요.`);
      const [row] = await tx.insert(contactGroups).values({ userId, name }).returning({ id: contactGroups.id });
      return row!.id;
    });
    await changed(userId);
    return reply.status(201).send({ id, name, contactIds: [] } satisfies ContactGroupDto);
  });

  route('PATCH', '/v1/groups/:id', async (req, _reply, userId) => {
    const id = idOf(req);
    const { name: rawName, contactIds } = body(req);
    if (rawName === undefined && contactIds === undefined) throw invalid();
    const name = rawName === undefined ? undefined : parseGroupName(rawName);
    const group = await locked(userId, async (tx) => {
      const [mine] = await tx.select({ id: contactGroups.id }).from(contactGroups).where(and(eq(contactGroups.id, id), eq(contactGroups.userId, userId)));
      if (!mine) throw notFound();
      if (name !== undefined) {
        await checkName(tx, userId, name, mine.id);
        await tx.update(contactGroups).set({ name }).where(eq(contactGroups.id, id));
      }
      if (contactIds !== undefined) {
        const ids = await ownContactIds(tx, userId, contactIds);
        await tx.delete(contactGroupMembers).where(eq(contactGroupMembers.groupId, id));
        if (ids.length) await tx.insert(contactGroupMembers).values(ids.map((contactId) => ({ groupId: id, contactId })));
      }
      return (await groupsOf(tx, userId, id))[0]!;
    });
    await changed(userId);
    return group;
  });

  route('DELETE', '/v1/groups/:id', async (req, reply, userId) => {
    const [gone] = await db.delete(contactGroups).where(and(eq(contactGroups.id, idOf(req)), eq(contactGroups.userId, userId))).returning({ id: contactGroups.id });
    if (!gone) throw notFound();
    await changed(userId);
    return reply.status(204).send();
  });
}
