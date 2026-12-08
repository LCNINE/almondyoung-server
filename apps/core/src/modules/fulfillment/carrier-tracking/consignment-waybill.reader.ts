import { Inject, Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { and, asc, count, eq, gte, inArray, isNotNull, lt, max, sql } from 'drizzle-orm';
import { wmsSchema, wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import { labelOrderNoOf } from '../waybill/waybill.reader';
import { withHandovers, type ConsignmentShipmentHandoverView } from './consignment-handover.judge';
import { CONSIGNMENT_HANDOVER_VIEWS, type ConsignmentHandoverViews } from './consignment-handover.ports';
import {
  judgeConsignmentWaybills,
  type ConsignmentDispatchFacts,
  type ConsignmentOrderFacts,
  type ConsignmentWaybillJudgement,
} from './consignment-waybill.judge';

export const MAX_PERIOD_DAYS = 31;
export const MAX_PAGE_LIMIT = 100;
export const MAX_PAGE_OFFSET = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 상자의 가장 늦은 출고 시각이 [from, to) 안인 상자를 limit 개씩 고른다.
 * needsCheck 면 그중 출고 번호가 «옛 번호가 있거나 지금 번호가 하나가 아님»인 상자만 — 쪽을 넘기지 않고 기간 전체에서 찾는다.
 * 판정하는 상자에서는 이 조건이 곧 판정기의 알림(attention)이고, 섞인 상자는 판정하지 않아 같은 번호 조건으로 mixed 에 든다.
 * 섞인 상자를 빼지 않는다 — 번호가 바뀐 섞인 상자도 정정할 상자이고, 섞임 규칙을 SQL 로 한 벌 더 두지 않는다.
 */
export type ConsignmentWaybillPageQuery = { from: Date; to: Date; limit: number; offset: number; needsCheck?: boolean };
type ConsignmentWaybillPageCondition = Required<ConsignmentWaybillPageQuery>;

/** 한 페이지 = 고른 상자들의 모든 출고 시도와 상자별 전달 상태. total 은 조건에 맞는 상자 수(섞인 상자 포함) */
export type ConsignmentWaybillPage = Omit<ConsignmentWaybillJudgement, 'shipments'> &
  ConsignmentWaybillPageCondition & { shipments: ConsignmentShipmentHandoverView[]; total: number };

export function consignmentWaybillPageOf(query: ConsignmentWaybillPageQuery): ConsignmentWaybillPageCondition {
  const { from, to, limit, offset } = query;
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    throw new BadRequestError('조회 기간이 올바른 날짜가 아닙니다.');
  }
  if (to.getTime() <= from.getTime()) throw new BadRequestError('조회 기간의 끝은 시작보다 늦어야 합니다.');
  if (to.getTime() - from.getTime() > MAX_PERIOD_DAYS * DAY_MS) {
    throw new BadRequestError(`조회 기간은 ${MAX_PERIOD_DAYS}일까지입니다.`);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new BadRequestError(`한 번에 1~${MAX_PAGE_LIMIT}개 상자까지 볼 수 있습니다.`);
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_PAGE_OFFSET) {
    throw new BadRequestError(`건너뛸 상자 수는 0~${MAX_PAGE_OFFSET}입니다.`);
  }
  return { from, to, limit, offset, needsCheck: query.needsCheck === true };
}

/** 위탁 화주의 출고 상자마다 출고 송장이 지금 번호인지, 택배사가 받았는지 읽는다. 쓰지 않는다. */
@Injectable()
export class ConsignmentWaybillReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    @Inject(CONSIGNMENT_HANDOVER_VIEWS) private readonly handovers: ConsignmentHandoverViews,
  ) {}

  async forHolder(holderId: string, query: ConsignmentWaybillPageQuery, tx?: DbTx): Promise<ConsignmentWaybillPage> {
    const page = consignmentWaybillPageOf(query);
    return this.dbService.run(async (trx) => {
      await this.assertHolder(trx, holderId);
      const { shipmentIds, total } = await this.pageOf(trx, holderId, page);
      const judged = await this.judgeShipments(trx, holderId, shipmentIds);
      return { ...page, total, ...judged, shipments: await this.withHandoversOf(trx, holderId, judged) };
    }, tx);
  }

  /**
   * 상자별 전달 상태와 같은 주문을 다른 상자 번호로 알린 기록을 붙인다. 읽기만 한다.
   * 다른 상자가 페이지 밖이면 그 상자만 다시 판정해 그 번호가 지금도 알릴 번호인지 정한다(상자마다 상한까지라 재판정 수도 묶인다).
   * 이 화주로 판정되지 않는 상자의 기록은 버린다.
   */
  private async withHandoversOf(
    trx: DbTx,
    holderId: string,
    judged: ConsignmentWaybillJudgement,
  ): Promise<ConsignmentShipmentHandoverView[]> {
    const shipmentIds = judged.shipments.map((s) => s.shipmentId);
    if (shipmentIds.length === 0) return [];
    const orders = await this.salesOrdersOf(trx, shipmentIds);
    const facts = await this.handovers.forPage(
      trx,
      holderId,
      new Map(shipmentIds.map((id) => [id, orders.get(id) ?? []])),
    );
    const onPage = new Set(shipmentIds);
    const others = [
      ...new Set(
        [...facts.sameOrder.values()]
          .flatMap((slice) => slice.records.map((r) => r.shipmentId))
          .filter((id) => !onPage.has(id)),
      ),
    ].sort();
    const elsewhere = others.length > 0 ? (await this.judgeShipments(trx, holderId, others)).shipments : [];
    const judgedAll = [...judged.shipments, ...elsewhere];
    const valid = new Set(judgedAll.flatMap((s) => (s.handoverDispatchAttemptId ? [s.handoverDispatchAttemptId] : [])));
    return withHandovers(judged.shipments, facts, valid, new Set(judgedAll.map((s) => s.shipmentId)));
  }

  /** 상자에 든 판매주문. 판매주문 없는 출고주문(보상 등)은 싣지 않는다 */
  async salesOrdersOf(trx: DbTx, shipmentIds: string[]): Promise<Map<string, string[]>> {
    if (shipmentIds.length === 0) return new Map();
    const fo = wmsTables.fulfillmentOrders;
    const rows = await trx
      .selectDistinct({ shipmentId: wmsTables.shipmentLines.shipmentId, salesOrderId: fo.salesOrderId })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(fo, eq(fo.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId))
      .where(and(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds), isNotNull(fo.salesOrderId)))
      .orderBy(asc(wmsTables.shipmentLines.shipmentId), asc(fo.salesOrderId));
    const out = new Map<string, string[]>();
    for (const { shipmentId, salesOrderId } of rows) {
      if (salesOrderId) out.set(shipmentId, [...(out.get(shipmentId) ?? []), salesOrderId]);
    }
    return out;
  }

  /** 정해진 상자들만 판정한다. 상자 순서는 받은 순서 — 전달 기록이 상자를 잠근 뒤 다시 판정할 때도 쓴다 */
  async judgeShipments(trx: DbTx, holderId: string, shipmentIds: string[]): Promise<ConsignmentWaybillJudgement> {
    if (shipmentIds.length === 0) return { rows: [], shipments: [], mixed: [] };
    const orders = await this.ordersOf(trx, shipmentIds);
    const position = new Map(shipmentIds.map((id, i) => [id, i]));
    // 상자 순서 안에서 출고 순서 — 정렬이 안정적이라 같은 입력은 같은 줄 순서다
    const facts = (await this.dispatchesOf(trx, shipmentIds)).sort(
      (x, y) => (position.get(x.shipmentId) ?? 0) - (position.get(y.shipmentId) ?? 0),
    );
    return judgeConsignmentWaybills(
      holderId,
      facts.map((fact) => ({ ...fact, orders: orders.get(fact.shipmentId) ?? [] })),
    );
  }

  /** 요청 테넌트 DB 에 없는 화주(다른 테넌트의 id 포함)는 없음이다 — 빈 페이지와 구별한다 */
  private async assertHolder(trx: DbTx, holderId: string): Promise<void> {
    const [found] = await trx
      .select({ id: wmsTables.holders.id })
      .from(wmsTables.holders)
      .where(eq(wmsTables.holders.id, holderId))
      .limit(1);
    if (!found) throw new NotFoundError('화주를 찾을 수 없습니다.');
  }

  /**
   * 상자를 고른다 — 출고 시도가 아니라 상자가 단위라 한 상자의 옛 번호·새 번호가 두 페이지로 갈리지 않는다.
   * 기간은 상자의 가장 늦은 출고 시각으로 본다. 정렬은 (그 시각, 상자 id). total 과 페이지는 한 문장에서 읽고, 마지막 페이지 뒤일 때만 따로 센다.
   */
  private async pageOf(
    trx: DbTx,
    holderId: string,
    page: ConsignmentWaybillPageCondition,
  ): Promise<{ shipmentIds: string[]; total: number }> {
    const a = wmsTables.dispatchAttempts;
    const w = wmsTables.waybills;
    const latest = max(a.dispatchedAt);
    const inPeriod = trx
      .select({ shipmentId: a.shipmentId, latest: latest.as('latest') })
      .from(a)
      .innerJoin(w, eq(w.id, a.waybillId))
      .where(and(inArray(a.shipmentId, this.holderShipments(trx, holderId)), ...this.dispatchedWarehouse()))
      .groupBy(a.shipmentId)
      // 집계식에는 열 타입이 없어 Date 를 그대로 넘길 수 없다 — 시각 문자열을 timestamptz 로 바꿔 비교한다
      .having(
        and(
          gte(latest, sql`${page.from.toISOString()}::timestamptz`),
          lt(latest, sql`${page.to.toISOString()}::timestamptz`),
          page.needsCheck ? this.needsCheck() : undefined,
        ),
      )
      .as('in_period');
    const rows = await trx
      .select({ shipmentId: inPeriod.shipmentId, total: sql<number>`count(*) over ()`.mapWith(Number) })
      .from(inPeriod)
      .orderBy(asc(inPeriod.latest), asc(inPeriod.shipmentId))
      .limit(page.limit)
      .offset(page.offset);
    if (rows.length > 0) return { shipmentIds: rows.map((r) => r.shipmentId), total: rows[0].total };
    if (page.offset === 0) return { shipmentIds: [], total: 0 };
    // 마지막 페이지 뒤 — 고른 상자가 없어도 total 은 준다
    const [{ total }] = await trx.select({ total: count() }).from(inPeriod);
    return { shipmentIds: [], total };
  }

  /**
   * 상자 집계 안에서 출고 번호만 본다 — 지금 번호 = 살아 있는 출고 + used 송장(판정기 numberOf 와 같은 사실).
   * 지금 번호가 아닌 시도가 하나라도 있으면(번호 바뀜·지금 번호 없음), 지금 번호가 하나가 아니면(둘 이상) 고른다.
   * 상자에 든 주문(섞임)은 보지 않는다.
   */
  private needsCheck() {
    const current = sql`(${wmsTables.dispatchAttempts.status} = 'dispatched' AND ${wmsTables.waybills.status} = 'used')`;
    return sql`(bool_or(NOT ${current}) OR count(*) FILTER (WHERE ${current}) <> 1)`;
  }

  /** 페이지 고르기와 시도 읽기가 같은 출고만 본다 */
  private dispatchedWarehouse() {
    const a = wmsTables.dispatchAttempts;
    return [
      eq(a.kind, 'warehouse'),
      inArray(a.status, ['dispatched', 'recalled']),
      isNotNull(a.dispatchedAt),
      isNotNull(wmsTables.waybills.trackingNo),
    ];
  }

  /** 화주는 출고주문에만 있다 — 상자 줄 → 출고주문 항목 → 출고주문으로 잇는다 */
  private holderShipments(trx: DbTx, holderId: string) {
    return trx
      .selectDistinct({ shipmentId: wmsTables.shipmentLines.shipmentId })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .where(
        and(eq(wmsTables.fulfillmentOrders.ownerId, holderId), eq(wmsTables.fulfillmentOrders.fulfillmentMode, '3pl')),
      );
  }

  /**
   * 상자마다 든 출고주문의 화주·모드·라벨 주문번호 전부 — 섞였는지는 판정이 본다.
   * 라벨과 같은 순서(상자 줄 id 순, 처음 나온 주문 먼저)로 모은다 — 라벨은 그 첫 주문을 «외 N건» 앞에 찍는다.
   */
  private async ordersOf(trx: DbTx, shipmentIds: string[]): Promise<Map<string, ConsignmentOrderFacts[]>> {
    const so = wmsTables.salesOrders;
    const rows = await trx
      .select({
        shipmentId: wmsTables.shipmentLines.shipmentId,
        ownerId: wmsTables.fulfillmentOrders.ownerId,
        fulfillmentMode: wmsTables.fulfillmentOrders.fulfillmentMode,
        displayOrderNo: so.displayOrderNo,
        orderDate: so.orderDate,
        channelOrderId: so.channelOrderId,
        manualVendorId: so.manualVendorId,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      // 판매주문 없는 출고주문(보상 등)도 있다 — 주문번호만 비고 섞임 판정은 그대로 한다
      .leftJoin(so, eq(so.id, wmsTables.fulfillmentOrders.salesOrderId))
      .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds))
      .orderBy(asc(wmsTables.shipmentLines.id));
    const out = new Map<string, ConsignmentOrderFacts[]>();
    const seen = new Set<string>();
    for (const { shipmentId, ownerId, fulfillmentMode, ...order } of rows) {
      const fact = { ownerId, fulfillmentMode, labelOrderNo: labelOrderNoOf(order) };
      const key = JSON.stringify([shipmentId, fact.ownerId, fact.fulfillmentMode, fact.labelOrderNo]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.set(shipmentId, [...(out.get(shipmentId) ?? []), fact]);
    }
    return out;
  }

  /** 창고에서 출고한 것만(되돌린 출고 포함). 상자 상태는 거르지 않는다 — 배송완료도 지금 번호다 */
  private async dispatchesOf(trx: DbTx, shipmentIds: string[]): Promise<Omit<ConsignmentDispatchFacts, 'orders'>[]> {
    const a = wmsTables.dispatchAttempts;
    const s = wmsTables.shipments;
    const w = wmsTables.waybills;
    const c = wmsTables.carrierTrackingChecks;
    const rows = await trx
      .select({
        dispatchAttemptId: a.id,
        attemptNo: a.attemptNo,
        attemptStatus: a.status,
        shipmentId: a.shipmentId,
        shipmentStatus: s.status,
        carrier: w.carrier,
        trackingNo: w.trackingNo,
        waybillStatus: w.status,
        dispatchedAt: a.dispatchedAt,
        carrierAcceptedAt: a.carrierAcceptedAt,
        acceptedScanAt: c.acceptedScanAt,
        carrierAnsweredAt: c.answeredAt,
      })
      .from(a)
      .innerJoin(s, eq(s.id, a.shipmentId))
      .innerJoin(w, eq(w.id, a.waybillId))
      .leftJoin(c, eq(c.dispatchAttemptId, a.id))
      .where(and(inArray(a.shipmentId, shipmentIds), ...this.dispatchedWarehouse()))
      .orderBy(asc(a.dispatchedAt), asc(a.id));
    return rows.flatMap(({ attemptStatus, trackingNo, dispatchedAt, acceptedScanAt, carrierAnsweredAt, ...row }) => {
      // dispatched·recalled 는 dispatchedAt 이 있어야 한다(DB 체크). 번호 없는 송장은 업체에 알릴 번호가 없다
      if (!trackingNo || !dispatchedAt) return [];
      if (attemptStatus !== 'dispatched' && attemptStatus !== 'recalled') return [];
      return [
        {
          ...row,
          attemptStatus,
          trackingNo,
          dispatchedAt,
          carrierAnsweredAt,
          check: { acceptedScanAt },
        },
      ];
    });
  }
}
