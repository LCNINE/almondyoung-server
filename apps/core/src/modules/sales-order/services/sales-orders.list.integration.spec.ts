import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { makeDb, makeDbService, inRollbackTx, seedPickableShipment } from '../../fulfillment/services/__support__';
import { SalesOrdersService } from './sales-orders.service';
import type { SalesOrderFilterDto } from '../dto/sales-order-filter.dto';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

// list() 는 this.db.run(fn, tx) 만 쓰므로 나머지 의존성은 미사용 → 빈 목으로 충분.
function makeService(db: PostgresJsDatabase<typeof wmsSchema>): SalesOrdersService {
  const noop = {} as never;
  return new SalesOrdersService(makeDbService(db), noop, noop, noop, noop, noop);
}

async function insertOrder(
  tx: DbTx,
  o: Partial<{
    status: 'pending' | 'confirmed' | 'cancelled' | 'timeout' | 'shipped' | 'delivered';
    orderDate: Date;
    channelOrderId: string;
    customerName: string | null;
    customerPhone: string | null;
    salesChannel: 'medusa' | 'naver' | 'coupang' | '3pl';
    displayOrderNo: string | null;
    shippingAddress: unknown;
  }> = {},
): Promise<string> {
  const [so] = await tx
    .insert(wmsTables.salesOrders)
    .values({
      channelOrderId: o.channelOrderId ?? `IT-${randomUUID().slice(0, 12)}`,
      displayOrderNo: o.displayOrderNo ?? null,
      salesChannel: o.salesChannel ?? 'medusa',
      status: o.status ?? 'confirmed',
      shippingAddress: o.shippingAddress ?? { recipientName: 'RCPT', phone: '01000000000' },
      customerName: o.customerName ?? null,
      customerPhone: o.customerPhone ?? null,
      orderDate: o.orderDate ?? new Date(),
    })
    .returning();
  return so.id;
}

async function insertLine(
  tx: DbTx,
  salesOrderId: string,
  l: Partial<{
    productName: string;
    fulfillmentKind: 'physical' | 'digital';
    almondDesignId: string;
  }> = {},
): Promise<void> {
  await tx.insert(wmsTables.salesOrderLines).values({
    salesOrderId,
    variantId: randomUUID(),
    productName: l.productName ?? 'IT Product',
    quantity: 1,
    unitPrice: 1000,
    fulfillmentKind: l.fulfillmentKind ?? null,
    almondDesignId: l.almondDesignId ?? null,
  });
}

async function insertRefundLink(
  tx: DbTx,
  salesOrderId: string,
  refundStatus: string,
  createdAt: Date,
  extraMeta: Record<string, unknown> = {},
): Promise<string> {
  const [row] = await tx
    .insert(wmsTables.businessLinks)
    .values({
      sourceType: 'sales_order',
      sourceId: salesOrderId,
      targetType: 'wallet_refund',
      targetId: randomUUID(),
      relationName: 'cancellation_linked_wallet_refund',
      metadata: { refundStatus, ...extraMeta },
      occurredAt: createdAt,
      createdAt,
    })
    .returning();
  return row.id;
}

describeIfDb('SalesOrdersService.list — server-side filters (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
  });
  afterAll(async () => {
    await client.end();
  });

  const run = (fn: (tx: DbTx, svc: SalesOrdersService, tag: string) => Promise<void>) =>
    inRollbackTx(db, async (tx) => {
      // 이 테스트가 만든 주문만 조회하도록 유니크 채널 접두사로 격리
      const tag = `TAG-${randomUUID().slice(0, 8)}`;
      await fn(tx, makeService(db), tag);
    });

  const listByKeyword = (svc: SalesOrdersService, tx: DbTx, extra: Partial<SalesOrderFilterDto>) =>
    svc.list({ limit: 100, offset: 0, keyword: undefined, ...extra } as SalesOrderFilterDto, tx, 'include');

  it('판매처 합집합을 목록과 주문·라인 건수에 동일하게 적용한다', async () => {
    await run(async (tx, svc, tag) => {
      const medusa = await insertOrder(tx, { channelOrderId: `${tag}-medusa`, salesChannel: 'medusa' });
      const naver = await insertOrder(tx, { channelOrderId: `${tag}-naver`, salesChannel: 'naver' });
      const coupang = await insertOrder(tx, { channelOrderId: `${tag}-coupang`, salesChannel: 'coupang' });
      const manual = await insertOrder(tx, { channelOrderId: `${tag}-3pl`, salesChannel: '3pl' });
      await insertLine(tx, medusa);
      await insertLine(tx, naver);
      await insertLine(tx, naver);
      await insertLine(tx, coupang);
      await insertLine(tx, manual);

      const cases: { filter: Partial<SalesOrderFilterDto>; ids: string[]; lineTotal: number }[] = [
        { filter: { channels: ['naver', 'coupang'] }, ids: [naver, coupang], lineTotal: 3 },
        { filter: { channel: 'medusa' }, ids: [medusa], lineTotal: 1 },
        { filter: { channel: 'naver', channels: ['naver', 'coupang'] }, ids: [naver, coupang], lineTotal: 3 },
        { filter: { channel: 'medusa', channels: ['naver', 'coupang'] }, ids: [medusa, naver, coupang], lineTotal: 4 },
        { filter: { channels: [] }, ids: [medusa, naver, coupang, manual], lineTotal: 5 },
      ];

      for (const { filter, ids, lineTotal } of cases) {
        const result = await listByKeyword(svc, tx, { keyword: tag, ...filter });

        expect(result.data.map((order) => order.id).sort()).toEqual(ids.sort());
        expect(result.total).toBe(ids.length);
        expect(result.lineTotal).toBe(lineTotal);
      }

      const page = await listByKeyword(svc, tx, { keyword: tag, channels: ['naver', 'coupang'], limit: 1 });

      expect(page.data).toHaveLength(1);
      expect(page.total).toBe(2);
      expect(page.lineTotal).toBe(3);
    });
  });

  it('KST 달력일 경계로 필터한다 (00:30 KST 포함, 익일 00:30 제외)', async () => {
    await run(async (tx, svc, tag) => {
      // KST 2026-07-22 00:30 == UTC 2026-07-21 15:30
      const inDay = await insertOrder(tx, {
        channelOrderId: `${tag}-in`,
        orderDate: new Date('2026-07-21T15:30:00.000Z'),
      });
      // KST 2026-07-23 00:30 == UTC 2026-07-22 15:30 (다음날)
      await insertOrder(tx, {
        channelOrderId: `${tag}-out`,
        orderDate: new Date('2026-07-22T15:30:00.000Z'),
      });

      const res = await listByKeyword(svc, tx, {
        startDate: '2026-07-22',
        endDate: '2026-07-22',
        keyword: tag,
      });
      const ids = res.data.map((d: { id: string }) => d.id);
      expect(ids).toContain(inDay);
      expect(res.data).toHaveLength(1);
    });
  });

  it('목록 data[].shipmentPhase — 페이지 주문마다 출고 단계가 실린다', async () => {
    await run(async (tx, svc, tag) => {
      const pending = await insertOrder(tx, { channelOrderId: `${tag}-p`, status: 'pending' });
      const preparing = await insertOrder(tx, { channelOrderId: `${tag}-r`, status: 'confirmed' });
      const cancelled = await insertOrder(tx, { channelOrderId: `${tag}-c`, status: 'cancelled' });
      const external = await insertOrder(tx, { channelOrderId: `${tag}-e`, status: 'shipped' });
      for (const id of [pending, preparing, cancelled, external]) await insertLine(tx, id);

      const res = await listByKeyword(svc, tx, { keyword: tag });
      const phaseById = new Map(res.data.map((d: { id: string; shipmentPhase: string }) => [d.id, d.shipmentPhase]));
      expect(phaseById.get(pending)).toBe('preparing');
      expect(phaseById.get(preparing)).toBe('preparing');
      expect(phaseById.get(cancelled)).toBe('cancelled');
      expect(phaseById.get(external)).toBe('external_shipped');
    });
  });

  it('CS 기본 조건은 접수·무효 업로드를 남기고 살아 있는 셀메이트 송장과 외부 출고를 뺀다', async () => {
    await run(async (tx, svc, tag) => {
      const received = await insertOrder(tx, { channelOrderId: `${tag}-received`, status: 'pending' });
      const uploaded = await insertOrder(tx, { channelOrderId: `${tag}-uploaded`, status: 'pending' });
      const voided = await insertOrder(tx, { channelOrderId: `${tag}-voided`, status: 'pending' });
      const external = await insertOrder(tx, { channelOrderId: `${tag}-external`, status: 'shipped' });

      await tx.insert(wmsTables.sellmateWaybills).values([
        { salesOrderId: uploaded, carrier: 'HANJIN', trackingNo: `S${randomUUID().replaceAll('-', '')}` },
        {
          salesOrderId: voided,
          carrier: 'HANJIN',
          trackingNo: `S${randomUUID().replaceAll('-', '')}`,
          voidedAt: new Date(),
          voidedBy: randomUUID(),
        },
      ]);

      const filtered = await listByKeyword(svc, tx, {
        keyword: tag,
        unshippedOnly: true,
        missingWaybillOnly: true,
      } as never);

      expect(filtered.data.map((order) => order.id).sort()).toEqual([received, voided].sort());

      const legacy = await listByKeyword(svc, tx, { keyword: tag });
      expect(legacy.data.map((order) => order.id).sort()).toEqual([received, uploaded, voided, external].sort());
    });
  });

  it('getOne(id).shipmentPhase — 상세에도 같은 단계가 실린다', async () => {
    await run(async (tx, svc, tag) => {
      const id = await insertOrder(tx, { channelOrderId: `${tag}-d`, status: 'confirmed' });
      await insertLine(tx, id);
      const ext = await insertOrder(tx, { channelOrderId: `${tag}-x`, status: 'delivered' });
      await insertLine(tx, ext);

      expect((await svc.getOne(id, tx))!.shipmentPhase).toBe('preparing');
      expect((await svc.getOne(ext, tx))!.shipmentPhase).toBe('external_shipped');
    });
  });

  it('getOne(id).fulfillmentOrder — 출고주문 id·상태만 싣고, 없으면 null', async () => {
    await run(async (tx, svc, tag) => {
      const withFo = await insertOrder(tx, { channelOrderId: `${tag}-fo` });
      await insertLine(tx, withFo);
      const [fo] = await tx
        .insert(wmsTables.fulfillmentOrders)
        .values({ salesOrderId: withFo, status: 'shipped' })
        .returning({ id: wmsTables.fulfillmentOrders.id });
      const withoutFo = await insertOrder(tx, { channelOrderId: `${tag}-nofo` });
      await insertLine(tx, withoutFo);

      expect((await svc.getOne(withFo, tx))!.fulfillmentOrder).toEqual({ id: fo.id, status: 'shipped' });
      expect((await svc.getOne(withoutFo, tx))!.fulfillmentOrder).toBeNull();
    });
  });

  it('getOne(id).lineRouteCounts — 창고·인쇄·디지털 라인 수를 싣는다', async () => {
    await run(async (tx, svc, tag) => {
      const printOnly = await insertOrder(tx, { channelOrderId: `${tag}-print` });
      await insertLine(tx, printOnly, { almondDesignId: randomUUID() });
      const mixed = await insertOrder(tx, { channelOrderId: `${tag}-mixed` });
      await insertLine(tx, mixed);
      await insertLine(tx, mixed, { almondDesignId: randomUUID() });
      await insertLine(tx, mixed, { fulfillmentKind: 'digital' });

      expect((await svc.getOne(printOnly, tx))!.lineRouteCounts).toEqual({ warehouse: 0, outsourced: 1, digital: 0 });
      expect((await svc.getOne(mixed, tx))!.lineRouteCounts).toEqual({ warehouse: 1, outsourced: 1, digital: 1 });
    });
  });

  it('getOne(id).lines[] — 상세 라인에도 matchingResolved 가 실린다', async () => {
    await run(async (tx, svc, tag) => {
      const id = await insertOrder(tx, { channelOrderId: `${tag}-m`, status: 'confirmed' });
      await insertLine(tx, id);

      const one = await svc.getOne(id, tx);
      expect(one!.lines[0]).toHaveProperty('matchingResolved');
    });
  });

  it('typeGroup: unmatched 는 매칭이 없어 FO 생성을 기다리는 주문만(라인 칸이 아니라 출고 대기열 기준)', async () => {
    await run(async (tx, svc, tag) => {
      const waiting = await insertOrder(tx, { channelOrderId: `${tag}-waiting` });
      await insertLine(tx, waiting);
      await tx
        .insert(wmsTables.fulfillmentOrderCreationBacklogs)
        .values({ salesOrderId: waiting, status: 'awaiting_matching', waitingVariantIds: [] });

      // 대기열이 끝난 주문은 «매칭안됨» 이 아니다 — 14번 행의 오탐은 옛 라인 칸으로 판정해서 생겼다
      const done = await insertOrder(tx, { channelOrderId: `${tag}-done` });
      await insertLine(tx, done);
      await tx
        .insert(wmsTables.fulfillmentOrderCreationBacklogs)
        .values({ salesOrderId: done, status: 'completed', waitingVariantIds: [] });

      const res = await listByKeyword(svc, tx, { keyword: tag, typeGroup: 'unmatched' });
      expect(res.data.map((d: { id: string }) => d.id)).toEqual([waiting]);
    });
  });

  it('라인마다 matchingResolved 를 낸다 — void 상품매칭도 해결로 본다', async () => {
    await run(async (tx, svc, tag) => {
      const voidVariant = randomUUID();
      await tx
        .insert(wmsTables.productMatchings)
        .values({ variantId: voidVariant, status: 'matched', strategy: 'void', isResolved: true });
      const order = await insertOrder(tx, { channelOrderId: `${tag}-resolved` });
      await tx.insert(wmsTables.salesOrderLines).values({
        salesOrderId: order,
        variantId: voidVariant,
        productName: 'void line',
        quantity: 1,
      });
      await insertLine(tx, order, { productName: 'unmatched line' });

      const res = await listByKeyword(svc, tx, { keyword: tag });
      const lines = res.data[0].lines as Array<{ productName: string; matchingResolved: boolean }>;
      expect(Object.fromEntries(lines.map((l) => [l.productName, l.matchingResolved]))).toEqual({
        'void line': true,
        'unmatched line': false,
      });
    });
  });

  it('외주(almond) 라인은 매칭 없이도 matchingResolved true, 디지털 라인은 기존대로 false', async () => {
    await run(async (tx, svc, tag) => {
      const order = await insertOrder(tx, { channelOrderId: `${tag}-almond` });
      await tx.insert(wmsTables.salesOrderLines).values({
        salesOrderId: order,
        variantId: randomUUID(),
        productName: 'almond line',
        quantity: 1,
        almondDesignId: randomUUID(),
      });
      await tx.insert(wmsTables.salesOrderLines).values({
        salesOrderId: order,
        variantId: randomUUID(),
        productName: 'digital line',
        quantity: 1,
        fulfillmentKind: 'digital',
        requiresShipping: false,
      });

      const res = await listByKeyword(svc, tx, { keyword: tag });
      const lines = res.data[0].lines as Array<{ productName: string; matchingResolved: boolean }>;
      expect(Object.fromEntries(lines.map((l) => [l.productName, l.matchingResolved]))).toEqual({
        'almond line': true,
        'digital line': false,
      });
    });
  });

  it('keyword: 상품명 / 수령자 / 주문번호 대상별 검색', async () => {
    await run(async (tx, svc, tag) => {
      const byProduct = await insertOrder(tx, { channelOrderId: `${tag}-p` });
      await insertLine(tx, byProduct, { productName: `${tag}-바나나킥` });

      const byReceiver = await insertOrder(tx, {
        channelOrderId: `${tag}-r`,
        shippingAddress: { recipientName: `${tag}-홍길동`, phone: '01011112222' },
      });
      await insertLine(tx, byReceiver, {});

      const productRes = await listByKeyword(svc, tx, {
        keyword: `${tag}-바나나킥`,
        keywordType: 'product',
      });
      expect(productRes.data.map((d: { id: string }) => d.id)).toEqual([byProduct]);

      const receiverRes = await listByKeyword(svc, tx, {
        keyword: `${tag}-홍길동`,
        keywordType: 'receiver',
      });
      expect(receiverRes.data.map((d: { id: string }) => d.id)).toEqual([byReceiver]);

      const orderNoRes = await listByKeyword(svc, tx, {
        keyword: `${tag}-p`,
        keywordType: 'orderNo',
      });
      expect(orderNoRes.data.map((d: { id: string }) => d.id)).toEqual([byProduct]);
    });
  });

  it('CS 보조 조건은 주문 단위 AND이며 기본만·보조만 조회도 유지한다', async () => {
    await run(async (tx, svc, tag) => {
      const matched = await insertOrder(tx, { channelOrderId: `${tag}-matched` });
      const differentProduct = await insertOrder(tx, { channelOrderId: `${tag}-other` });
      await insertLine(tx, matched, { productName: `${tag}-상품A` });
      await insertLine(tx, matched, { productName: `${tag}-상품C` });
      await insertLine(tx, differentProduct, { productName: `${tag}-상품B` });

      const both = await listByKeyword(svc, tx, {
        keywordType: 'orderNo',
        keyword: `${tag}-matched`,
        secondaryKeywordType: 'product',
        secondaryKeyword: `${tag}-상품A`,
      });
      expect(both.data.map((order: { id: string }) => order.id)).toEqual([matched]);
      expect(both.total).toBe(1);
      expect(both.lineTotal).toBe(2);

      const impossible = await listByKeyword(svc, tx, {
        keywordType: 'orderNo',
        keyword: `${tag}-matched`,
        secondaryKeywordType: 'product',
        secondaryKeyword: `${tag}-상품B`,
      });
      expect(impossible.total).toBe(0);

      const secondaryOnly = await listByKeyword(svc, tx, {
        secondaryKeywordType: 'product',
        secondaryKeyword: `${tag}-상품A`,
      });
      expect(secondaryOnly.data.map((order: { id: string }) => order.id)).toEqual([matched]);

      const primaryOnly = await listByKeyword(svc, tx, { keywordType: 'orderNo', keyword: `${tag}-matched` });
      expect(primaryOnly.data.map((order: { id: string }) => order.id)).toEqual([matched]);

      const differentLines = await listByKeyword(svc, tx, {
        keywordType: 'product',
        keyword: `${tag}-상품A`,
        secondaryKeywordType: 'product',
        secondaryKeyword: `${tag}-상품C`,
      });
      expect(differentLines.data.map((order: { id: string }) => order.id)).toEqual([matched]);
    });
  });

  it('keyword: 고객 주문번호(display_order_no)를 표기 그대로 찾는다', async () => {
    await run(async (tx, svc, tag) => {
      // 고객이 부르는 번호. 관리자 목록은 20260910-3900, 알림은 #3900 으로 같은 주문을 가리킨다.
      const target = await insertOrder(tx, {
        channelOrderId: `${tag}-target`,
        displayOrderNo: '3900',
        orderDate: new Date('2026-09-10T01:00:00.000Z'),
      });
      // 부분일치로 검색하면 딸려 들어올 번호 — 등호로 걸러져야 한다.
      await insertOrder(tx, { channelOrderId: `${tag}-noise`, displayOrderNo: '13900' });

      for (const keyword of ['20260910-3900', '#3900', '3900', '03900']) {
        const res = await listByKeyword(svc, tx, { keyword, keywordType: 'orderNo' });
        expect(res.data.map((d: { id: string }) => d.id)).toEqual([target]);
      }

      // 내부 채널 주문 ID 로도 여전히 찾을 수 있어야 한다 (기존 동작 유지)
      const byChannelId = await listByKeyword(svc, tx, {
        keyword: `${tag}-target`,
        keywordType: 'orderNo',
      });
      expect(byChannelId.data.map((d: { id: string }) => d.id)).toEqual([target]);

      // 통합검색도 같은 번호를 찾아야 한다
      const unified = await listByKeyword(svc, tx, { keyword: '20260910-3900', keywordType: 'all' });
      expect(unified.data.map((d: { id: string }) => d.id)).toEqual([target]);
    });
  });

  it('keyword: 현재 셀메이트 송장번호를 정확히 찾고 무효 번호는 제외한다', async () => {
    await run(async (tx, svc, tag) => {
      const activeOrder = await insertOrder(tx, { channelOrderId: `${tag}-active` });
      const voidedOrder = await insertOrder(tx, { channelOrderId: `${tag}-voided` });
      const activeNo = `S${randomUUID().replaceAll('-', '')}`;
      const voidedNo = `S${randomUUID().replaceAll('-', '')}`;

      await tx.insert(wmsTables.sellmateWaybills).values([
        { salesOrderId: activeOrder, carrier: 'HANJIN', trackingNo: activeNo },
        {
          salesOrderId: voidedOrder,
          carrier: 'HANJIN',
          trackingNo: voidedNo,
          voidedAt: new Date(),
          voidedBy: randomUUID(),
        },
      ]);

      const formattedNo = `${activeNo.slice(0, 5)}-${activeNo.slice(5)}`;
      const active = await listByKeyword(svc, tx, { keyword: formattedNo, keywordType: 'trackingNo' });
      const voided = await listByKeyword(svc, tx, { keyword: voidedNo, keywordType: 'trackingNo' });
      const partial = await listByKeyword(svc, tx, { keyword: activeNo.slice(0, 8), keywordType: 'trackingNo' });

      expect(active.data.map((order) => order.id)).toEqual([activeOrder]);
      expect(voided.data).toEqual([]);
      expect(partial.data).toEqual([]);
    });
  });

  it('keyword: 현재 WMS 송장번호로 상자에 담긴 주문을 찾는다', async () => {
    await run(async (tx, svc) => {
      const fixture = await seedPickableShipment(tx);
      const [linked] = await tx
        .select({ salesOrderId: wmsTables.fulfillmentOrders.salesOrderId })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .innerJoin(
          wmsTables.fulfillmentOrders,
          eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
        )
        .where(eq(wmsTables.shipmentLines.shipmentId, fixture.shipmentId))
        .limit(1);

      const active = await listByKeyword(svc, tx, { keyword: fixture.trackingNo, keywordType: 'trackingNo' });
      expect(active.data.map((order) => order.id)).toEqual([linked.salesOrderId]);

      await tx
        .update(wmsTables.waybills)
        .set({ status: 'voided', voidedAt: new Date() })
        .where(eq(wmsTables.waybills.id, fixture.waybillId));
      const voided = await listByKeyword(svc, tx, { keyword: fixture.trackingNo, keywordType: 'trackingNo' });
      expect(voided.data).toEqual([]);
    });
  });

  it('refundIssueOnly: 어드민 화면과 동일 규칙 (미완료 manual_pending 또는 최신 failed; 정식 종결만 제외)', async () => {
    await run(async (tx, svc, tag) => {
      // ① 최신이 manual_pending → 포함
      const pending = await insertOrder(tx, { channelOrderId: `${tag}-pending`, status: 'cancelled' });
      await insertRefundLink(tx, pending, 'failed', new Date('2026-01-01T00:00:00Z'));
      await insertRefundLink(tx, pending, 'manual_pending', new Date('2026-01-02T00:00:00Z'));

      // ② manual_pending 을 완결(completedRefundLinkId 로 종결)한 succeeded → 제외
      const completed = await insertOrder(tx, { channelOrderId: `${tag}-completed`, status: 'cancelled' });
      const mpLinkId = await insertRefundLink(tx, completed, 'manual_pending', new Date('2026-01-01T00:00:00Z'));
      await insertRefundLink(tx, completed, 'succeeded', new Date('2026-01-03T00:00:00Z'), {
        completedRefundLinkId: mpLinkId,
      });

      // ③ 미완료 manual_pending + 뒤에 '무관한' succeeded(다른 링크를 완결) → 여전히 미처리라 포함
      const unrelated = await insertOrder(tx, { channelOrderId: `${tag}-unrelated`, status: 'cancelled' });
      await insertRefundLink(tx, unrelated, 'manual_pending', new Date('2026-01-01T00:00:00Z'));
      await insertRefundLink(tx, unrelated, 'succeeded', new Date('2026-01-03T00:00:00Z'), {
        completedRefundLinkId: randomUUID(), // 이 주문의 manual_pending 을 가리키지 않음
      });

      // ④ failed(t1) 후 무관 succeeded(t2, 최신) → 최신이 failed 아님·미완료 mp 없음 → 제외
      const retried = await insertOrder(tx, { channelOrderId: `${tag}-retried`, status: 'cancelled' });
      await insertRefundLink(tx, retried, 'failed', new Date('2026-01-01T00:00:00Z'));
      await insertRefundLink(tx, retried, 'succeeded', new Date('2026-01-02T00:00:00Z'));

      const res = await listByKeyword(svc, tx, { keyword: tag, refundIssueOnly: true });
      expect(res.data.map((d: { id: string }) => d.id).sort()).toEqual([pending, unrelated].sort());
    });
  });

  describe('refundIssueOnly — 환불 결정 전·실패 (K7 PR4)', () => {
    it('살아 있는 주문의 닫히지 않은 manual_pending 이 걸린다', async () => {
      await run(async (tx, svc, tag) => {
        const alive = await insertOrder(tx, { channelOrderId: `${tag}-alive`, status: 'confirmed' });
        await insertRefundLink(tx, alive, 'manual_pending', new Date('2026-01-01T00:00:00Z'));

        const res = await listByKeyword(svc, tx, { keyword: tag, refundIssueOnly: true });
        expect(res.data.map((d: { id: string }) => d.id)).toEqual([alive]);
      });
    });

    it('waived 로 닫힌 manual_pending 은 안 걸린다', async () => {
      await run(async (tx, svc, tag) => {
        const waived = await insertOrder(tx, { channelOrderId: `${tag}-waived`, status: 'cancelled' });
        const mpLinkId = await insertRefundLink(tx, waived, 'manual_pending', new Date('2026-01-01T00:00:00Z'));
        await insertRefundLink(tx, waived, 'waived', new Date('2026-01-02T00:00:00Z'), {
          completedRefundLinkId: mpLinkId,
        });

        const res = await listByKeyword(svc, tx, { keyword: tag, refundIssueOnly: true });
        expect(res.data).toEqual([]);
      });
    });

    it('최신 링크가 requested 면 걸린다, 그 뒤 succeeded 가 오면 안 걸린다', async () => {
      await run(async (tx, svc, tag) => {
        const stuck = await insertOrder(tx, { channelOrderId: `${tag}-stuck`, status: 'cancelled' });
        await insertRefundLink(tx, stuck, 'requested', new Date('2026-01-01T00:00:00Z'));

        const done = await insertOrder(tx, { channelOrderId: `${tag}-done`, status: 'cancelled' });
        await insertRefundLink(tx, done, 'requested', new Date('2026-01-01T00:00:00Z'));
        await insertRefundLink(tx, done, 'succeeded', new Date('2026-01-02T00:00:00Z'));

        const res = await listByKeyword(svc, tx, { keyword: tag, refundIssueOnly: true });
        expect(res.data.map((d: { id: string }) => d.id)).toEqual([stuck]);
      });
    });
  });

  it('total 은 주문 수, lineTotal 은 라인 수 를 반환한다', async () => {
    await run(async (tx, svc, tag) => {
      const o1 = await insertOrder(tx, { channelOrderId: `${tag}-1` });
      await insertLine(tx, o1, {});
      await insertLine(tx, o1, {});
      const o2 = await insertOrder(tx, { channelOrderId: `${tag}-2` });
      await insertLine(tx, o2, {});

      const res = await listByKeyword(svc, tx, { keyword: tag });
      expect(res.total).toBe(2);
      expect(res.lineTotal).toBe(3);
    });
  });

  it('sort=oldest 는 먼저 들어온 주문부터 돌려준다', async () => {
    await run(async (tx, svc, tag) => {
      const ids = [
        await insertOrder(tx, { channelOrderId: `${tag}-1` }),
        await insertOrder(tx, { channelOrderId: `${tag}-2` }),
      ].sort();

      // 한 트랜잭션의 createdAt 은 같아 id 2차 정렬이 순서를 정한다
      const oldest = await listByKeyword(svc, tx, { keyword: tag, sort: 'oldest' });
      const newest = await listByKeyword(svc, tx, { keyword: tag });

      expect(oldest.data.map((d) => d.id)).toEqual(ids);
      expect(newest.data.map((d) => d.id)).toEqual([...ids].reverse());
    });
  });
});
