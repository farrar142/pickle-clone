import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { and, asc, eq, lte, ne } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { permissionRequests, tasks, vaultCardSites, vaultItems, vaultKeys, vaultOneTime, type DbExecutor } from '@pickle/db';
import { announcePermissionAnswer, applyVaultAnswerTx, clearPending, markPending, postMessage, waitNonePending, type VaultAnswer } from '@pickle/events';
import { LOGIN_CODE_MASK } from '@pickle/protocol';
import {
  cardSiteBindBytes,
  itemSiteBindBytes,
  keyProofBytes,
  sameServiceSites,
  VaultError,
  VAULT_LIMITS,
  verifyVaultSignature,
  type CommandEnvelope,
  type CompleteResponse,
  type LogRecordsResponse,
  type VaultErrorCode,
  type VaultItemView,
  type VaultNodeInfo,
  type VaultOverview,
  type VaultRecord,
  type VaultRequestData,
  revokeLoginState,
} from '@pickle/vault';
import { emit } from '@pickle/core/connect/events.js';
import { releaseMcp } from '@pickle/core/mcp/attach.js';
import { forgetSecretSource } from '@pickle/core/mcp/secretSource.js';
import type { AppContext, VaultAdapters } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { clientKey } from '../password/limits.js';
import { RateLimiter } from '../rateLimit.js';
import { freshLoginAt } from '../reauth.js';
import { cancelTransfer, claimTransfer, clearTransfer, createTransfer, peekTransfer, takeTransfer, uploadTransfer } from '../vaultTransfer.js';
import { badRequest, isObject, onlyKeys, parseItem, saveItem, updateItem, type VaultOwner } from '../vaultItems.js';
import { registrableDomain, storedSiteOf } from '../vaultSite.js';

const TRANSFERS_PER_MINUTE = 10;
/** 모델 이름에 받지 않는 글자: 제어 문자, 방향 제어 문자, 줄·문단 나눔, 짝 없는 surrogate. */
const UNSAFE_TEXT = /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u;
/** 옮기기 본문의 상한. */
const TRANSFER_BODY_LIMIT = 1024;
const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;
/** HPKE `enc` 32바이트와, MK 32바이트에 tag 16바이트를 더한 암호문. */
const SEALED_ENC = /^[A-Za-z0-9_-]{43}$/;
const SEALED_CT = /^[A-Za-z0-9_-]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NODE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/;
const ONE_TIME_ID = /^[A-Za-z0-9_-]{8,128}$/;
/** `log/list` 가 주는 이름 꼬리의 글자. `/` 가 있으면 다른 계정의 접두어로 나간다. */
const LOG_NAME = /^(?!\.{1,2}$)[A-Za-z0-9_~.-]{1,900}$/;
const CHALLENGE_TTL_SECONDS = 300;
/** 노드가 맡긴 값을 지우는 가장 늦은 시각. */
const ONE_TIME_TTL_MS = 24 * 3600_000;
/** 남용을 막는 상한. 금고 노드의 것(`deploy/vault-node` 의 패치)과 같다. */
const ONE_TIME_PER_ACCOUNT = 100;

const NODE_STATUS: Partial<Record<VaultErrorCode, number>> = {
  not_allowed: 403,
  delegation_absent: 409,
  key_mismatch: 409,
  setting_changed: 409,
  one_time_absent: 409,
  too_large: 413,
  record_invalid: 422,
  account_limit: 429,
  internal: 500,
  timeout: 504,
  not_booted: 503,
  closing: 503,
  log_store_unavailable: 503,
  capacity_unavailable: 503,
  unreachable: 503,
};

const challengeKey = (userId: string, challenge: string) => `pickle:vault:challenge:${userId}:${challenge}`;

/** 서명한 본문(b64u JSON). 서명은 앱과 노드가 확인하고, api 는 필요한 칸만 읽는다. */
function readBody(body: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const itemView = (r: typeof vaultItems.$inferSelect): VaultItemView => ({
  id: r.id,
  keyId: r.keyId,
  kind: r.kind as VaultItemView['kind'],
  site: r.site,
  username: r.username,
  label: r.label,
  sites: r.sites,
  allowPlain: r.allowPlain,
  card: r.cardLast4 === null ? null : { last4: r.cardLast4, exp: r.cardExp ?? '', holder: r.cardHolder ?? '', ...(r.cardZip ? { zip: r.cardZip } : {}) },
  hasTotp: r.totpRecord !== null,
  record: r.record as VaultRecord,
  totpRecord: r.totpRecord as VaultRecord | null,
  updatedAt: r.updatedAt.toISOString(),
});

type Handler = (o: { userId: string; sessionId: string; vault: VaultAdapters; req: FastifyRequest; reply: FastifyReply; body: unknown; params: Record<string, string> }) => Promise<unknown>;

export function registerVaultRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const auth = requireAuth(ctx);
  const perMinute = (max: number) => new RateLimiter(max, 60_000, now);
  const limits = {
    saves: perMinute(VAULT_LIMITS.savesPerMinute),
    commands: perMinute(VAULT_LIMITS.commandsPerMinute),
    // 명령마다 challenge 를 새로 받으므로 명령 수를 깎지 않게 따로 센다.
    challenges: perMinute(VAULT_LIMITS.commandsPerMinute),
    lists: perMinute(VAULT_LIMITS.commandsPerMinute),
    records: perMinute(VAULT_LIMITS.commandsPerMinute),
    transferCreates: perMinute(TRANSFERS_PER_MINUTE),
    transferClaims: perMinute(TRANSFERS_PER_MINUTE),
    transferUploads: perMinute(TRANSFERS_PER_MINUTE),
  };

  /** 지운 비밀 정보로 했던 MCP 연결의 기록을 버린다(명세 23 §5). */
  const releaseSources = async (userId: string, dropped: Awaited<ReturnType<typeof forgetSecretSource>>) => {
    for (const { serverId, record } of dropped) await releaseMcp(ctx.connectQueue, { userId, serverId, record, revoke: false });
    if (dropped.length) await emit({ db, redis }, userId, 'mcp.changed', {});
  };

  const route = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, limit: RateLimiter | null, handle: Handler, bodyLimit = 128 * 1024) =>
    app.route({
      method,
      url,
      preHandler: auth,
      bodyLimit,
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        const { userId, sessionId } = req.auth!;
        try {
          if (!ctx.vault) throw new ApiError(404, 'vault_unavailable', '지금은 비밀 보관을 쓸 수 없어요.');
          const wait = limit?.hit(userId) ?? null;
          if (wait !== null) throw new ApiError(429, 'rate_limited', '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });
          return await handle({ userId, sessionId, vault: ctx.vault, req, reply, body: req.body, params: req.params as Record<string, string> });
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          if (e instanceof VaultError) return sendError(reply, new ApiError(NODE_STATUS[e.code] ?? 400, e.code, '보안 서버가 요청을 처리하지 못했어요.'));
          throw e;
        }
      },
    });

  const keyOf = async (userId: string) => (await db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1))[0];
  const ownerOf = async (userId: string): Promise<VaultOwner> => {
    const key = await keyOf(userId);
    if (!key) throw new ApiError(409, 'key_required', '암호화 키가 필요해요.');
    return { userId, keyId: key.keyId, signPk: key.signPk };
  };
  const nodesOf = async (vault: VaultAdapters): Promise<VaultNodeInfo[]> => vault.secrets.nodes();

  route('GET', '/v1/vault', null, async ({ userId, vault }): Promise<VaultOverview> => {
    const key = await keyOf(userId);
    const items = await db.select().from(vaultItems).where(eq(vaultItems.userId, userId)).orderBy(asc(vaultItems.createdAt), asc(vaultItems.id));
    // 보안 서버가 잠시 없어도 저장한 목록은 보인다.
    const nodes = await nodesOf(vault).catch((e) => {
      if (e instanceof VaultError) return [];
      throw e;
    });
    return {
      key: key ? { keyId: key.keyId, signPk: key.signPk, logPk: key.logPk, createdAt: key.createdAt.toISOString(), takenBy: key.takenAt ? { model: key.takenByModel ?? '', at: key.takenAt.toISOString() } : null } : null,
      access: { until: key?.accessUntil?.toISOString() ?? null },
      items: items.map(itemView),
      nodes,
    };
  });

  route('POST', '/v1/vault/key/challenge', limits.saves, async ({ userId }) => {
    const challenge = randomBytes(32).toString('base64url');
    await redis.set(challengeKey(userId, challenge), '1', 'EX', CHALLENGE_TTL_SECONDS);
    return { challenge };
  });

  route('POST', '/v1/vault/key', limits.saves, async ({ userId, sessionId, vault, body }) => {
    if (!isObject(body) || !onlyKeys(body, ['signPk', 'logPk', 'challenge', 'proof', 'idToken'])) throw badRequest();
    const { signPk, logPk, challenge, proof, idToken } = body;
    if (typeof signPk !== 'string' || !PUBLIC_KEY.test(signPk) || typeof logPk !== 'string' || !PUBLIC_KEY.test(logPk)) throw badRequest();
    if (typeof challenge !== 'string' || !PUBLIC_KEY.test(challenge) || typeof proof !== 'string') throw badRequest();
    if (idToken !== undefined && typeof idToken !== 'string') throw badRequest();
    if ((await redis.del(challengeKey(userId, challenge))) !== 1 || !verifyVaultSignature(signPk, keyProofBytes({ userId, challenge, signPk, logPk }), proof)) {
      throw new ApiError(400, 'bad_proof', '키를 확인하지 못했어요.');
    }
    const keyId = createHash('sha256').update(Buffer.from(signPk, 'base64url')).digest().subarray(0, 8).toString('hex');
    const old = await keyOf(userId);
    // 같은 키를 다시 올린 것은 답을 못 받은 재전송이다.
    if (old?.signPk === signPk && old.logPk === logPk) return { keyId };
    if (old) {
      if (!(await ctx.reauth.isFresh({ userId, sessionId, ...(idToken ? { idToken } : {}) }))) throw new ApiError(403, 'reauth_required', '다시 로그인해 주세요.');
      await revokeLoginState(redis, userId);
      await vault.loginStates.delete({ userId });
    }
    const at = new Date(now());
    const dropped = await db.transaction(async (tx) => {
      const records = await forgetSecretSource(tx, userId);
      // 옛 키의 것은 풀 수 없다. 확인한 곳은 항목과 함께 지워진다.
      await tx.delete(vaultItems).where(eq(vaultItems.userId, userId));
      await tx.delete(vaultOneTime).where(eq(vaultOneTime.userId, userId));
      const content = { keyId, signPk, logPk, accessUntil: null, takenByModel: null, takenAt: null, createdAt: at };
      await tx.insert(vaultKeys).values({ userId, ...content }).onConflictDoUpdate({ target: vaultKeys.userId, set: content });
      return records;
    });
    await releaseSources(userId, dropped);
    await clearTransfer(redis, userId);
    return { keyId };
  });

  // 보관함 키 옮기기(명세 13).
  const gone = () => new ApiError(404, 'transfer_not_found', '옮기기 요청이 끝났어요.');
  const taken = () => new ApiError(409, 'transfer_claimed', '이미 다른 곳에서 확인한 요청이에요.');
  const transferId = (params: Record<string, string>) => {
    if (!REQUEST_ID.test(params.id!)) throw gone();
    return params.id!;
  };

  route('POST', '/v1/vault/transfers', limits.transferCreates, async ({ userId, sessionId, req, body }) => {
    if (!isObject(body) || !onlyKeys(body, ['model'])) throw badRequest();
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!model || model.length > 100 || UNSAFE_TEXT.test(model)) throw badRequest();
    if (!(await ctx.reauth.isFresh({ userId, sessionId }))) throw new ApiError(403, 'reauth_required', '다시 로그인해 주세요.');
    if (!(await keyOf(userId))) throw new ApiError(409, 'key_required', '암호화 키가 필요해요.');
    const made = await createTransfer(redis, userId, now(), { creator: sessionId, model, signedInAt: (await freshLoginAt(redis, sessionId)) ?? now(), network: clientKey(req.ip) });
    if (made === 'busy') throw new ApiError(409, 'transfer_busy', '다른 기기에서 확인해 주세요.');
    return { requestId: made.id, expiresAt: new Date(made.expiresAt).toISOString() };
  }, TRANSFER_BODY_LIMIT);

  route('POST', '/v1/vault/transfers/:id/claim', limits.transferClaims, async ({ userId, sessionId, req, body, params }) => {
    if (body !== undefined && !(isObject(body) && onlyKeys(body, []))) throw badRequest();
    const found = await claimTransfer(redis, userId, now(), transferId(params), sessionId);
    if (found === 'gone') throw gone();
    if (found === 'taken') throw taken();
    if (found === 'own') throw new ApiError(403, 'not_allowed', '다른 기기에서 확인해 주세요.');
    return { model: found.model, signedInAt: new Date(found.signedInAt).toISOString(), differentNetwork: found.network !== clientKey(req.ip) };
  }, TRANSFER_BODY_LIMIT);

  route('PUT', '/v1/vault/transfers/:id/sealed', limits.transferUploads, async ({ userId, sessionId, reply, body, params }) => {
    if (!isObject(body) || !onlyKeys(body, ['keyId', 'enc', 'ct'])) throw badRequest();
    const { keyId, enc, ct } = body;
    if (typeof keyId !== 'string' || typeof enc !== 'string' || typeof ct !== 'string' || !SEALED_ENC.test(enc) || !SEALED_CT.test(ct)) throw badRequest();
    const id = transferId(params);
    if ((await keyOf(userId))?.keyId !== keyId) throw new ApiError(409, 'key_mismatch', '암호화 키가 바뀌었어요.');
    const result = await uploadTransfer(redis, userId, now(), id, sessionId, { keyId, enc, ct });
    if (result === 'gone') throw gone();
    if (result === 'taken') throw taken();
    return reply.status(204).send();
  }, TRANSFER_BODY_LIMIT);

  route('GET', '/v1/vault/transfers/:id/sealed', null, async ({ userId, sessionId, reply, params }) => {
    const id = transferId(params);
    const ready = await peekTransfer(redis, userId, now(), id, sessionId);
    if (ready === 'gone') throw gone();
    if ('pending' in ready) return reply.status(202).send({ state: ready.pending });
    // 알림을 맡기지 못하면 값을 두고 실패한다. 새 기기가 다시 부른다.
    await queueNotices(userId, id, ready.sealed.keyId, ready.model);
    const found = await takeTransfer(redis, userId, now(), id, sessionId);
    if (found === 'gone') throw gone();
    void reply.header('cache-control', 'no-store');
    return found.sealed;
  });

  route('DELETE', '/v1/vault/transfers/:id', null, async ({ userId, sessionId, reply, params }) => {
    if (!(await cancelTransfer(redis, userId, now(), transferId(params), sessionId))) throw gone();
    return reply.status(204).send();
  });

  /** 값을 꺼내기 전에 알림을 맡긴다. job 은 실제로 꺼냈을 때만 보낸다. 요청마다 한 번이다. */
  const queueNotices = async (userId: string, requestId: string, keyId: string, model: string) => {
    await ctx.noticeQueue.add('record', { kind: 'record', userId, requestId, keyId, model }, { jobId: `record-${requestId}` });
    await ctx.noticeQueue.add('push', { kind: 'push', userId, requestId }, { jobId: `push-${requestId}` });
    if (ctx.mail) await ctx.noticeMailQueue.add('mail', { userId, requestId }, { jobId: `mail-${requestId}` });
  };

  route('GET', '/v1/vault/nodes', null, async ({ vault }) => ({ nodes: await nodesOf(vault) }));

  const nodeParam = (params: Record<string, string>) => {
    if (!NODE_ID.test(params.node!)) throw badRequest();
    return params.node!;
  };

  route('POST', '/v1/vault/nodes/:node/challenge', limits.challenges, async ({ vault, params }) => vault.secrets.challenge(nodeParam(params)));

  route('POST', '/v1/vault/nodes/:node/commands', limits.commands, async ({ userId, vault, body, params }) => {
    const node = nodeParam(params);
    const envelope = isObject(body) && onlyKeys(body, ['envelope']) ? body.envelope : undefined;
    if (!isObject(envelope) || !onlyKeys(envelope, ['v', 'node', 'enc', 'ct'])) throw badRequest();
    if (envelope.v !== 4 || envelope.node !== node || typeof envelope.enc !== 'string' || typeof envelope.ct !== 'string') throw badRequest();
    const answer = await vault.secrets.command(node, { userId, envelope: envelope as unknown as CommandEnvelope });
    const reply = readBody(answer.reply.body);
    const key = await keyOf(userId);
    if (key && reply.ok === true && reply.key_id === key.keyId && typeof reply.deadline_ms === 'number') {
      // 위임이 없으면(끄기 포함) 지금을 만료로 적는다: 로그인 상태 정리가 놓치지 않는다.
      const accessUntil = new Date(reply.deadline_ms > 0 ? reply.deadline_ms : now());
      await db.update(vaultKeys).set({ accessUntil }).where(eq(vaultKeys.userId, userId));
      // 명령은 노드에서 이미 끝났다. 지우기가 실패해도 답은 돌려주고 worker 의 1분 정리에 맡긴다.
      if (reply.command === 'off') await revokeLoginState(redis, userId);
      if (reply.command === 'off') await vault.loginStates.delete({ userId }).catch((e: unknown) => console.error('[api] 로그인 상태를 지우지 못했다', { userId, error: (e as Error).name }));
    }
    return { reply: answer.reply };
  });

  route('POST', '/v1/vault/log/list', limits.lists, async ({ userId, vault, body }) => {
    const request = isObject(body) && onlyKeys(body, ['request']) ? body.request : undefined;
    if (!isObject(request) || !onlyKeys(request, ['body', 'sig']) || typeof request.body !== 'string' || typeof request.sig !== 'string') throw badRequest();
    const owner = await ownerOf(userId);
    const asked = readBody(request.body);
    // 남의 `sign_pk` 로 서명한 요청은 노드가 받아 주므로 여기서 막는다.
    if (asked.type !== 'list_request' || asked.sign_pk !== owner.signPk) throw new ApiError(403, 'not_allowed', '내 접근 기록만 볼 수 있어요.');
    return vault.secrets.listLog({ body: request.body, sig: request.sig });
  });

  route('POST', '/v1/vault/log/records', limits.records, async ({ userId, vault, body }): Promise<LogRecordsResponse> => {
    if (!isObject(body) || !onlyKeys(body, ['family', 'names'])) throw badRequest();
    const { family, names } = body;
    if (family !== 's' && family !== 'e') throw badRequest();
    if (!Array.isArray(names) || names.length > VAULT_LIMITS.logNamesPerRequest) throw badRequest();
    if (!names.every((n): n is string => typeof n === 'string' && LOG_NAME.test(n))) throw badRequest();
    // 읽는 자리는 계정의 `key_id` 로만 정한다.
    const { keyId } = await ownerOf(userId);
    const found = await vault.logs.read({ keyId, family, names }).catch((e: unknown) => {
      console.error('[api] 접근 기록을 읽지 못했다', { userId, error: (e as Error).name });
      throw new VaultError('log_store_unavailable');
    });
    return { records: found.map((r) => ({ name: r.name, body: r.body ? Buffer.from(r.body).toString('base64url') : null })) };
  });

  route('POST', '/v1/vault/items', limits.saves, async ({ userId, body }) => {
    const owner = await ownerOf(userId);
    const item = parseItem(body, owner);
    return { id: await db.transaction((tx) => saveItem(tx, owner, item, new Date(now()))) };
  });

  const myItem = async (userId: string, id: string) => {
    const [row] = UUID.test(id) ? await db.select().from(vaultItems).where(and(eq(vaultItems.id, id), eq(vaultItems.userId, userId))).limit(1) : [];
    if (!row) throw new ApiError(404, 'item_not_found', '저장한 항목이 없어요.');
    return row;
  };

  /** 그 로그인으로 남긴 상태를 지운다. 같은 서비스의 나라별 사이트의 것도 그 로그인의 것이지만, 따로 저장한 로그인이 있는 곳은 그 로그인의 것이다. */
  const forgetLogin = async (userId: string, vault: VaultAdapters, row: { id: string; site: string | null }) => {
    const others = await db.select({ site: vaultItems.site }).from(vaultItems).where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'login'), ne(vaultItems.id, row.id)));
    const kept = new Set(others.map((o) => registrableDomain(o.site!)));
    const peers = sameServiceSites(row.site!).map(registrableDomain).filter((d) => !kept.has(d));
    for (const domain of new Set([registrableDomain(row.site!), ...peers])) {
      await revokeLoginState(redis, userId, domain);
      await vault.loginStates.delete({ userId, domain });
    }
  };

  route('PUT', '/v1/vault/items/:id', limits.saves, async ({ userId, vault, body, params }) => {
    const row = await myItem(userId, params.id!);
    const owner = await ownerOf(userId);
    const item = parseItem(body, owner);
    if (row.kind !== item.kind) throw badRequest();
    // 사이트나 아이디가 바뀌면 옛 계정의 로그인 상태는 남기지 않는다.
    if (item.kind === 'login' && (row.site !== item.site || row.username !== item.username)) {
      await forgetLogin(userId, vault, row);
    }
    try {
      await db.transaction((tx) => updateItem(tx, owner, row.id, item, new Date(now())));
    } catch (e) {
      const err = e as { code?: string; cause?: { code?: string } };
      if ((err.cause?.code ?? err.code) === '23505') throw new ApiError(400, 'invalid_request', '같은 아이디가 이미 저장돼 있어요.');
      throw e;
    }
    return { id: row.id };
  });

  route('DELETE', '/v1/vault/items/:id', limits.saves, async ({ userId, vault, params }) => {
    const row = await myItem(userId, params.id!);
    // 연결 끊기는 그 사이트에서 로그아웃이다. 상태를 먼저 지워 실패하면 다시 누를 수 있게 한다.
    if (row.kind === 'login') {
      await forgetLogin(userId, vault, row);
    }
    const dropped = await db.transaction(async (tx) => {
      const records = await forgetSecretSource(tx, userId, row.id);
      await tx.delete(vaultItems).where(eq(vaultItems.id, row.id));
      return records;
    });
    await releaseSources(userId, dropped);
    return {};
  });

  const myRequest = async (userId: string, id: string) => {
    const [r] = UUID.test(id) ? await db.select().from(permissionRequests).where(and(eq(permissionRequests.id, id), eq(permissionRequests.userId, userId), eq(permissionRequests.kind, 'vault'))).limit(1) : [];
    if (!r) throw new ApiError(404, 'request_not_found', '입력 카드를 찾을 수 없어요.');
    return r;
  };

  /**
   * 열린 입력 대기를 확정한다. 요청 행을 잠가 채팅 말과 겨루고, `write` 는 답과 같은 트랜잭션에서 돈다.
   * 이미 닫혔으면 `write` 만 하고 `open: false` 를 준다.
   */
  async function answer<T>(
    userId: string,
    requestId: string,
    write: (tx: DbExecutor, open: boolean) => Promise<T>,
    outcome: (written: T) => Pick<VaultAnswer, 'result' | 'status' | 'doneText' | 'answerText' | 'itemId'>,
  ): Promise<{ open: boolean; written: T }> {
    // 새 말의 판정이 끝나기를 기다린다(버튼 답과 같다).
    const held = `${requestId}:${randomUUID()}`;
    await markPending(redis, 'held', userId, held, ctx.config.judgeHoldMs * 2);
    try {
      await waitNonePending(redis, 'judging', userId, ctx.config.judgeHoldMs);
      const out = await db.transaction(async (tx) => {
        const [r] = await tx.select().from(permissionRequests).where(eq(permissionRequests.id, requestId)).for('update').limit(1);
        const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, r!.taskId)).limit(1);
        const open = r!.status === 'open' && task?.status === 'awaiting_permission';
        const written = await write(tx, open);
        const envs = open ? await applyVaultAnswerTx(tx, { userId, requestId, taskId: r!.taskId, answeredBy: 'app', at: new Date(now()), ...outcome(written) }) : null;
        return { open, written, envs, taskId: r!.taskId };
      });
      if (out.envs) {
        await announcePermissionAnswer(redis, { userId, taskId: out.taskId, requestId, envs: out.envs });
        // 못 넣어도 답은 확정됐고 worker 의 1분 정리가 다시 넣는다.
        await ctx.computerQueue.enqueueResume(out.taskId, userId, requestId).catch((e: unknown) => console.error('[api] 재개 job 을 넣지 못했다', { taskId: out.taskId, error: (e as Error).name }));
      }
      return out;
    } finally {
      await clearPending(redis, 'held', userId, held);
    }
  }

  /** 맡긴 값의 표시를 남긴다. 값은 앱이 노드 명령(`deposit`)으로 이미 맡겼다. */
  async function keepOneTime(tx: DbExecutor, owner: VaultOwner, o: { id: string; taskId: string | null; label: string; site: string | null }): Promise<void> {
    // 키 행을 잠가 개수를 센다(동시에 맡겨도 상한을 넘지 않는다).
    await tx.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, owner.userId)).for('update');
    const at = now();
    await tx.delete(vaultOneTime).where(and(eq(vaultOneTime.userId, owner.userId), lte(vaultOneTime.expiresAt, new Date(at))));
    const held = await tx.select({ id: vaultOneTime.id }).from(vaultOneTime).where(eq(vaultOneTime.userId, owner.userId));
    if (held.length >= ONE_TIME_PER_ACCOUNT) throw new ApiError(429, 'account_limit', '맡긴 값이 너무 많아요.');
    const inserted = await tx
      .insert(vaultOneTime)
      .values({ ...o, userId: owner.userId, keyId: owner.keyId, expiresAt: new Date(at + ONE_TIME_TTL_MS) })
      .onConflictDoNothing()
      .returning({ id: vaultOneTime.id });
    if (inserted.length === 0) throw badRequest();
  }

  route('POST', '/v1/vault/requests/:id/complete', limits.saves, async ({ userId, body, params }): Promise<CompleteResponse> => {
    const request = await myRequest(userId, params.id!);
    const data = request.vault as VaultRequestData;
    // 같은 답의 재전송은 같은 결과다.
    const replay = request.answeredBy === 'app' && request.answeredAt !== null && data.result !== null && data.result !== 'forgot' && data.result !== 'dismissed' && data.result !== 'expired';
    const done = (itemId?: string): CompleteResponse => ({ saved: true, request: 'answered', ...(itemId ? { itemId } : {}) });
    const ended = (open: boolean, itemId?: string): CompleteResponse => ({ saved: true, request: open ? 'answered' : 'closed', ...(itemId ? { itemId } : {}) });

    if (data.form === 'access') {
      if (!isObject(body) || Object.keys(body).length > 0) throw badRequest();
      if (replay) return done();
      const out = await answer(userId, request.id, async () => null, () => ({ result: 'on', status: 'done', doneText: '켰어요', answerText: '접근을 켬' }));
      return ended(out.open);
    }

    const owner = await ownerOf(userId);

    if (data.form === 'card_site' || data.form === 'item_site') {
      const bind = isObject(body) && onlyKeys(body, ['bind']) ? body.bind : undefined;
      if (typeof bind !== 'string') throw badRequest();
      // 서명은 요청에 적힌 항목 기록과 체인으로 확인한다. 앱이 보낸 값은 서명뿐이다.
      const signedBytes = (data.form === 'card_site' ? cardSiteBindBytes : itemSiteBindBytes)({ userId, recordId: data.recordId!, chain: data.chain! });
      if (!verifyVaultSignature(owner.signPk, signedBytes, bind)) throw new ApiError(400, 'bad_bind', '서명이 맞지 않아요.');
      if (replay) return done();
      const out = await answer(
        userId,
        request.id,
        async (tx, open) => {
          if (!open) return false;
          const content = { bind, confirmedAt: new Date(now()) };
          // 맡긴 값의 확인은 그 행에 둔다(값과 함께 지워진다).
          if (!UUID.test(data.itemId!)) {
            const [held] = await tx.select({ confirmed: vaultOneTime.confirmed }).from(vaultOneTime).where(and(eq(vaultOneTime.id, data.itemId!), eq(vaultOneTime.userId, userId))).for('update').limit(1);
            if (!held) return false;
            await tx.update(vaultOneTime).set({ confirmed: [...held.confirmed, { chain: data.chain!, bind }] }).where(eq(vaultOneTime.id, data.itemId!));
            return true;
          }
          const [card] = await tx.select({ record: vaultItems.record }).from(vaultItems).where(and(eq(vaultItems.id, data.itemId!), eq(vaultItems.userId, userId))).for('update').limit(1);
          // 카드를 띄운 사이에 항목이 바뀌었거나 지워졌다.
          if ((card?.record as VaultRecord | undefined)?.id !== data.recordId) return false;
          await tx.insert(vaultCardSites).values({ itemId: data.itemId!, chain: data.chain!, ...content }).onConflictDoUpdate({ target: [vaultCardSites.itemId, vaultCardSites.chain], set: content });
          return true;
        },
        (kept) =>
          kept
            ? { result: 'confirmed', status: 'done', doneText: data.purchase ? '결제하고 이곳에 넣기로 했어요' : '이곳에 넣기로 했어요', answerText: '이곳에 넣기' }
            : // 거절이 아니다: 모델이 다시 부르면 새 카드 기록으로 다시 묻는다.
              { result: 'expired', status: 'expired', doneText: null, answerText: data.form === 'card_site' ? '카드가 바뀜' : '저장한 값이 바뀜' },
      );
      return ended(out.open && out.written);
    }

    if (data.form === 'code' || (data.form === 'secret' && data.once)) {
      // `chat`: 사용자가 채팅에 적은 번호를 앱이 암호화해 맡긴 것. 대화에는 가린 말만 남긴다.
      const typedInChat = isObject(body) && body.chat === true && data.form === 'code';
      const oneTimeId = isObject(body) && onlyKeys(body, ['oneTimeId', 'chat']) ? body.oneTimeId : undefined;
      // 인증번호는 그 화면의 사이트에만 쓴다. 비밀 값은 사이트 없이도 맡긴다(작업에 묶지 않고 하루 둔다).
      if (typeof oneTimeId !== 'string' || !ONE_TIME_ID.test(oneTimeId) || (data.form === 'code' && data.site === null)) throw badRequest();
      if (replay) return done();
      const code = data.form === 'code';
      const out = await answer(
        userId,
        request.id,
        async (tx, open) => {
          const site = data.site === null ? null : storedSiteOf(data.site);
          if (open) await keepOneTime(tx, owner, { id: oneTimeId, taskId: site === null ? null : request.taskId, label: data.label ?? '인증번호', site });
        },
        () => ({ result: 'ready', status: 'done', doneText: code ? '보냈어요' : '맡겼어요', answerText: code ? '확인' : '맡김', itemId: oneTimeId }),
      );
      if (typedInChat && out.open) await postMessage(db, redis, { userId, role: 'user', kind: 'text', body: { text: LOGIN_CODE_MASK }, clientId: `login-code:${request.id}` });
      return ended(out.open);
    }

    const item = parseItem(body, owner);
    if (item.kind !== data.form) throw badRequest();
    // 카드에 보인 호스트가 아닌 곳에 쓰일 값으로 답할 수 없다.
    const site = data.site === null ? null : storedSiteOf(data.site);
    if (item.kind === 'login' && (site === null || item.site !== site)) throw badRequest();
    if (replay) return done(data.itemId);
    const out = await answer(
      userId,
      request.id,
      (tx) => saveItem(tx, owner, item, new Date(now())),
      (itemId) => ({ result: 'saved', status: 'done', doneText: item.kind === 'card' ? '카드를 저장했어요' : '금고에 저장했어요', answerText: '저장함', itemId }),
    );
    return ended(out.open, out.written);
  });

  route('POST', '/v1/vault/requests/:id/dismiss', limits.saves, async ({ userId, body, params }) => {
    const request = await myRequest(userId, params.id!);
    const data = request.vault as VaultRequestData;
    const reason = isObject(body) && onlyKeys(body, ['reason', 'what']) ? body.reason : undefined;
    const what = isObject(body) ? body.what : undefined;
    if (what !== undefined && !(what === 'username' && reason === 'forgot')) throw badRequest();
    if (reason !== 'closed' && !(reason === 'forgot' && data.form === 'login')) throw badRequest();
    // 이미 닫힌 카드의 닫기는 아무것도 하지 않는다. 앱은 `closed` 로 누른 것이 반영되지 않았음을 안다.
    const out = await answer(userId, request.id, async () => null, () =>
      reason === 'forgot'
        ? { result: 'forgot', status: 'closed', doneText: null, ...(what ? { what: 'username' as const, answerText: '아이디를 모름' } : { answerText: '비밀번호를 모름' }) }
        : { result: 'dismissed', status: 'closed', doneText: null, answerText: '닫음' },
    );
    // 같은 닫기의 재전송은 반영된 것이다.
    const replay = request.answeredBy === 'app' && data.result === (reason === 'forgot' ? 'forgot' : 'dismissed');
    return { request: out.open || replay ? 'answered' : 'closed' };
  });
}
