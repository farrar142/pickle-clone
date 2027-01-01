// 파트너 서비스를 채팅에서 쓰는 도구(명세 21 §16.11): 검색 → 고르기 → 결제 승인 → 결과.
// 주문은 매번 허락 카드를 거치고, 승인 한 번에 한 번만 넣는다. 확인하지 못한 주문은 「확인 필요」로 남긴다.
import { createHash } from 'node:crypto';
import { jsonSchema, tool, type ToolSet } from 'ai';
import { and, desc, eq } from 'drizzle-orm';
import type { AgentCall } from '@pickle/agent';
import { partnerOrders } from '@pickle/db';
import type { PartnerKind } from '@pickle/protocol';
import type { ApprovedCall, FeatureDeps, ToolConfirm, WorkerFeature } from '../base/feature.js';
import { loadPartners, PartnerRejected, type PartnerQuote, type PartnerRequest, type PartnerService } from './services.js';

export const PARTNER_SEARCH = 'partner_search';
export const PARTNER_ORDER = 'partner_order';
export const PARTNER_RESULT = 'partner_result';

const LABELS: Record<PartnerKind, string> = { travel: '여행', gift: '선물', business: '사업', proxy: '대리', consult: '상담', signature: '서명' };
const nameOf = (service: PartnerService): string => service.name ?? `${LABELS[service.kind]} 서비스`;

interface Answer {
  ok: boolean;
  label: string;
  text: string;
}

const won = (price: number): string => `${price.toLocaleString('ko-KR')}원`;

/** 승인 뒤에 달라지면 다시 묻는 것: 상품·금액·조건·결제 방식·보내는 것. */
const hashOf = (quote: PartnerQuote, request: PartnerRequest): string =>
  createHash('sha256').update(JSON.stringify([quote.item.id, quote.item.title, quote.item.price, quote.terms, quote.pay, quote.account ?? null, request.details])).digest('hex');

const requestOf = (input: unknown): { kind: string; request: PartnerRequest } => {
  const o = (input ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return { kind: text(o.kind, 20), request: { itemId: text(o.itemId, 200), details: text(o.details, 500) } };
};

const failed = (label: string, text: string): Answer => ({ ok: false, label, text });

export function createPartnerFeature(services: readonly PartnerService[]): WorkerFeature {
  const serviceOf = (kind: string) => services.find((s) => s.kind === kind);
  const kinds = services.map((s) => s.kind);
  const kind = { type: 'string' as const, enum: kinds };
  const tools = (): ToolSet => ({
    [PARTNER_SEARCH]: tool({
      description: '파트너 서비스에서 상품을 찾는다. 결과를 주인에게 보이고 고르게 한다.',
      inputSchema: jsonSchema({ type: 'object', properties: { kind, query: { type: 'string' } }, required: ['kind', 'query'], additionalProperties: false }),
    }),
    [PARTNER_ORDER]: tool({
      description: '주인이 고른 상품을 주문한다. 허락 카드는 서버가 띄우니 말로 먼저 묻지 않는다. details 에는 이 주문에 꼭 필요한 것만 적는다(카드 번호·비밀번호는 적지 않는다).',
      inputSchema: jsonSchema({ type: 'object', properties: { kind, itemId: { type: 'string' }, details: { type: 'string' } }, required: ['kind', 'itemId'], additionalProperties: false }),
    }),
    [PARTNER_RESULT]: tool({
      description: '파트너 서비스에 넣은 가장 최근 주문의 상태와 결과를 본다.',
      inputSchema: jsonSchema({ type: 'object', properties: { kind }, required: ['kind'], additionalProperties: false }),
    }),
  });
  const guide = `파트너 서비스(${services.map((s) => `${s.kind}: ${nameOf(s)}`).join(', ')})는 ${PARTNER_SEARCH} 로 찾고, 주인이 고른 것만 ${PARTNER_ORDER} 로 주문하고, ${PARTNER_RESULT} 로 결과를 본다. 실패했거나 확인하지 못한 주문을 됐다고 말하지 않는다.`;

  async function search(input: unknown): Promise<Answer> {
    const o = (input ?? {}) as { kind?: string; query?: string };
    const service = serviceOf(String(o.kind));
    const label = '파트너 서비스에서 찾았어요';
    if (!service) return failed('찾지 못했어요', '쓸 수 없는 서비스다.');
    try {
      const items = (await service.search(String(o.query ?? '').slice(0, 200))).slice(0, 10);
      const lines = items.map((i) => `- itemId=${i.id} | ${i.title} | ${i.price === null ? '결제 없음' : won(i.price)} | ${i.summary}`);
      return { ok: true, label, text: lines.length ? lines.join('\n') : '찾은 것이 없다.' };
    } catch {
      return failed('찾지 못했어요', '서비스에 닿지 않아 찾지 못했다.');
    }
  }

  async function confirm(call: AgentCall): Promise<ToolConfirm | null> {
    const { kind: asked, request } = requestOf(call.input);
    const service = serviceOf(asked);
    if (!service || !request.itemId) return null;
    const quote = await service.quote(request).catch(() => null);
    if (!quote) return null;
    const price = quote.item.price;
    const rows = [
      { label: '서비스', value: nameOf(service), ...(service.name ? {} : { ours: true }) },
      { label: '고른 것', value: quote.item.title },
      ...(price === null ? [] : [{ label: '금액', value: won(price), ours: true }]),
      { label: '취소·환불', value: quote.terms },
      ...(quote.pay ? [{ label: '결제', value: quote.pay === 'account' ? (quote.account ?? '연결한 계정') : '결제 페이지에서', ...(quote.pay === 'account' && quote.account ? {} : { ours: true }) }] : []),
      { label: '보내는 정보', value: request.details ? `고른 것 · ${request.details}` : '고른 것', ours: true },
    ];
    return { emoji: '🛎️', title: price === null ? '이대로 신청할까요?' : '이대로 결제할까요?', rows, pin: { serverId: `partner:${service.kind}`, tool: request.itemId.slice(0, 200), hash: hashOf(quote, request) } };
  }

  async function order(deps: FeatureDeps, userId: string, call: AgentCall, approved: ApprovedCall | undefined): Promise<Answer> {
    const { kind: asked, request } = requestOf(call.input);
    const service = serviceOf(asked);
    const label = '주문하지 않았어요';
    if (!service || !approved || approved.serverId !== `partner:${service.kind}` || approved.tool !== request.itemId) {
      return failed(label, '허락 카드 없이는 주문하지 않는다. 서비스에 닿지 않아 카드를 띄우지 못했을 수 있다. 주문했다고 말하지 않는다.');
    }
    // 이미 넣어 본 승인이면 다시 견적을 내거나 넣지 않고 조회한다(그 사이 상품이 팔렸을 수 있다).
    const byRequest = () => deps.db.select().from(partnerOrders).where(eq(partnerOrders.requestId, approved.requestId));
    let [row] = await byRequest();
    let fresh = false;
    if (!row) {
      const quote = await service.quote(request).catch(() => null);
      if (!quote) return failed(label, '서비스에 닿지 않아 주문하지 않았다.');
      if (hashOf(quote, request) !== approved.hash) return failed(label, `허락을 받은 뒤 금액이나 상품, 조건이 달라져 주문하지 않았다. ${PARTNER_ORDER} 를 다시 부르면 새 카드로 묻는다.`);
      [row] = await deps.db
        .insert(partnerOrders)
        .values({ userId, requestId: approved.requestId, kind: service.kind, title: quote.item.title, price: quote.item.price, status: 'placing', createdAt: deps.now() })
        .onConflictDoNothing()
        .returning();
      fresh = !!row;
      row ??= (await byRequest())[0]!;
    }
    if (row.status === 'failed') return failed('주문하지 못했어요', '서비스가 주문을 받지 않았다. 주문되지 않았다.');
    const id = row.id;
    const save = (set: Partial<typeof partnerOrders.$inferInsert>) => deps.db.update(partnerOrders).set(set).where(eq(partnerOrders.id, id));
    let placed = null;
    if (fresh) {
      try {
        placed = await service.order(request, id);
      } catch (e) {
        if (e instanceof PartnerRejected) {
          await save({ status: 'failed' });
          return failed('주문하지 못했어요', '서비스가 주문을 받지 않았다. 주문되지 않았다.');
        }
      }
    }
    placed ??= await service.lookup(id).catch(() => null);
    if (!placed) {
      await save({ status: 'unknown' });
      return failed('주문 확인이 필요해요', '주문이 들어갔는지 확인하지 못했다. 「확인 필요」로 남겼다. 됐다고 말하지 말고 다시 주문하지 않는다.');
    }
    await save({ status: placed.payUrl ? 'awaiting_payment' : 'ordered', orderId: placed.orderId });
    if (placed.payUrl) return { ok: true, label: '결제 페이지를 받았어요', text: `아직 결제 전이다. 결제 페이지 ${placed.payUrl} 를 브라우저로 열어 결제한다(결제 수단은 금고와 허락을 거친다). 결제를 마치기 전에는 주문됐다고 말하지 않는다.` };
    return { ok: true, label: '주문했어요', text: `주문을 넣었다(${row.title}). 결과는 ${PARTNER_RESULT} 로 본다.` };
  }

  async function result(deps: FeatureDeps, userId: string, input: unknown): Promise<Answer> {
    const asked = String((input as { kind?: unknown } | null)?.kind);
    const service = serviceOf(asked);
    const [row] = await deps.db.select().from(partnerOrders).where(and(eq(partnerOrders.userId, userId), eq(partnerOrders.kind, asked))).orderBy(desc(partnerOrders.createdAt)).limit(1);
    const label = '주문 상태를 봤어요';
    if (!service || !row) return { ok: true, label, text: '넣은 주문이 없다.' };
    const save = (set: Partial<typeof partnerOrders.$inferInsert>) => deps.db.update(partnerOrders).set(set).where(eq(partnerOrders.id, row.id));
    if (row.status === 'failed') return { ok: true, label, text: `「${row.title}」 주문은 실패했다.` };
    try {
      let { orderId } = row;
      let payUrl: string | undefined;
      if (!orderId || row.status === 'awaiting_payment') {
        const found = await service.lookup(row.id);
        orderId ??= found?.orderId ?? null;
        if (!orderId) return { ok: true, label, text: `「${row.title}」 주문은 확인이 필요하다. 들어갔는지 모른다.` };
        payUrl = found?.payUrl;
        await save({ status: payUrl ? 'awaiting_payment' : 'ordered', orderId });
      }
      const got = await service.result(orderId);
      if (got.status === 'pending') {
        const unpaid = payUrl ? ` 결제를 마치지 않았다면 결제 페이지 ${payUrl} 를 브라우저로 연다. 결제를 확인하기 전에는 주문됐다고 말하지 않는다.` : '';
        return { ok: true, label, text: `「${row.title}」 주문은 아직 끝나지 않았다. ${got.text}${unpaid}` };
      }
      await save({ status: got.status });
      return { ok: true, label, text: `「${row.title}」 주문 ${got.status === 'done' ? '결과' : '은 실패했다'}: ${got.text}` };
    } catch {
      return failed('주문 상태를 못 봤어요', `「${row.title}」 주문의 상태를 확인하지 못했다. 됐다고 말하지 않는다.`);
    }
  }

  return {
    name: 'partners',
    async chatTools(deps, ctx) {
      if (!services.length) return null;
      // 작업이 없는 서버에는 허락 카드를 띄울 곳이 없어 주문을 주지 않는다.
      const { [PARTNER_ORDER]: orderTool, ...reads } = tools();
      return {
        tools: { ...reads, ...(deps.queues.computerQueue && !ctx.call ? { [PARTNER_ORDER]: orderTool! } : {}) },
        guides: [guide],
        plain: true,
        startsTask: [PARTNER_ORDER],
        run: (calls) =>
          Promise.all(
            calls.map(async (call) => {
              if (call.name === PARTNER_ORDER) return { call, ok: false, text: '주문은 작업에서 한다.' };
              const { ok, text } = call.name === PARTNER_SEARCH ? await search(call.input) : await result(deps, ctx.userId, call.input);
              return { call, ok, text };
            }),
          ),
      };
    },
    async taskTools(deps, { userId, outside }) {
      if (!services.length) return null;
      const { [PARTNER_ORDER]: orderTool, ...reads } = tools();
      return {
        // 자동화가 시작한 일은 읽기만 한다.
        tools: { ...reads, ...(outside ? {} : { [PARTNER_ORDER]: orderTool! }) },
        guides: [guide],
        plain: true,
        // 승인받은 카드는 제 시간 한도를 가진 도구에만 전해진다(어댑터가 요청마다 15초로 끊는다).
        ownsTime: [PARTNER_ORDER, PARTNER_SEARCH, PARTNER_RESULT],
        confirm: async (call) => (call.name === PARTNER_ORDER ? confirm(call) : null),
        run: (call, _seen, approved) => (call.name === PARTNER_ORDER ? order(deps, userId, call, approved) : call.name === PARTNER_SEARCH ? search(call.input) : result(deps, userId, call.input)),
      };
    },
  };
}

export const partnerFeature: WorkerFeature = createPartnerFeature(loadPartners(process.env));
