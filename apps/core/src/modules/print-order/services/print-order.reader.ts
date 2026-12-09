import { Injectable } from '@nestjs/common';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { wmsSchema, wmsTables, type DbTx } from '../../inventory/schema/inventory.schema';
import { CUSTOMER_FILE_UNDELIVERED_ERROR } from '../print-source';
import { type PrintOrderRow, type PrintOrderStatus } from '../schema/print-order.schema';
import { VENDOR_CANCELLED, VENDOR_JOB_ERROR_PREFIX } from './print-order-tracking.manager';
import { lineCanceledQuantitySql, lineRemainingSql } from '../../sales-order/line-quantities/line-quantities.sql';
import { channelOrderNoLike } from '../../sales-order/manual-order-input/channel-order-no-like';
import { printLineSql } from '../../product-matching/line-composition/line-resolved.sql';

export const PRINT_ORDER_TABS = [
  'cancel_refused',
  'awaiting_payment',
  'vendor_attention',
  'test_pending',
  'failed',
  'unsupported',
  'all',
] as const;
export type PrintOrderTab = (typeof PRINT_ORDER_TABS)[number];
export interface CustomerFileRejection {
  salesOrderLineId: string;
  variantId: string;
  channelOrderId: string;
  channelOrderItemId: string | null;
  productName: string;
  rejectedAt: Date;
  // 와우프레스 작업상태 코드. 에러 문구는 화면이 이 값으로 고른다
  jobstat: number | null;
}

export interface CustomerLineProgressRow {
  salesOrderLineId: string;
  channelOrderItemId: string | null;
  status: PrintOrderStatus;
  vendorInProduction: boolean;
  trackingNumber: string | null;
}

export const PRINT_ORDER_PAGE_SIZE = 50;
export const PRINT_ORDER_MAX_PAGE_SIZE = 100;
export const PRINT_ORDER_MAX_PAGE = 10_000;

export interface PrintOrderSummary {
  cancelRefused: number;
  awaitingPayment: number;
  vendorAttention: number;
  testPending: number;
  failed: number;
  unsupported: number;
  total: number;
}

export interface PrintOrderListItem extends PrintOrderRow {
  channelOrderId: string;
  displayOrderNo: string | null;
  customerName: string | null;
  customerPhone: string | null;
  productName: string;
  salesCancelFailed: boolean;
}

export interface PrintOrderListQuery {
  tab: PrintOrderTab;
  q: string;
  page: number;
  pageSize: number;
}

// 연락처는 하이픈·공백·+82 표기가 섞여 저장된다. 숫자만 남기고, 82 로 시작하는 국제 표기(10자리 이상)는 앞의 82 를 0 으로 바꾼다.
// 아래 SQL(storedPhoneDigits)과 같은 규칙이다
const COUNTRY_CODE = '82';
const MIN_INTERNATIONAL_DIGITS = 10;

export function phoneDigits(value: string): string {
  const digits = value.replace(/[^0-9]/g, '');
  return digits.startsWith(COUNTRY_CODE) && digits.length >= MIN_INTERNATIONAL_DIGITS
    ? `0${digits.slice(COUNTRY_CODE.length)}`
    : digits;
}

export function storedPhoneDigits(column: SQLWrapper): SQL {
  const digits = sql`regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g')`;
  return sql`(CASE WHEN starts_with(${digits}, ${COUNTRY_CODE}) AND length(${digits}) >= ${MIN_INTERNATIONAL_DIGITS} THEN '0' || substr(${digits}, ${COUNTRY_CODE.length + 1}) ELSE ${digits} END)`;
}

// 인쇄는 취소됐는데 판매주문 줄에 아직 취소되지 않은 수량이 남은 행(환불이 열리지 않음). 기록이 아니라 지금 상태에서 구한다
export function refundNotOpenedSql(): SQL {
  const t = wmsTables.printOrders;
  const orders = wmsTables.salesOrders;
  const lines = wmsTables.salesOrderLines;
  return sql`(${t.status} = 'cancelled' and ${orders.status} <> 'cancelled' and ${lines.quantity} > ${lineCanceledQuantitySql(lines.id, 'any')})`;
}

export interface PrintSalesLineState {
  salesOrderStatus: string;
  quantity: number;
}

@Injectable()
export class PrintOrderReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  // 고객이 다시 올려야 하는 파일이 있는 자기 인쇄 줄. 스토어프론트 알림 벨이 읽는다
  async customerFileRejections(customerId: string, tx?: DbTx): Promise<CustomerFileRejection[]> {
    const t = wmsTables.printOrders;
    const lines = wmsTables.salesOrderLines;
    const orders = wmsTables.salesOrders;
    const rows = await this.dbService.run(
      (trx) =>
        trx
          .select({
            salesOrderLineId: t.salesOrderLineId,
            variantId: lines.variantId,
            channelOrderId: orders.channelOrderId,
            channelOrderItemId: lines.channelOrderItemId,
            productName: lines.productName,
            rejectedAt: t.fileRejectedAt,
            jobstat: t.fileRejectedJobstat,
          })
          .from(t)
          .innerJoin(lines, eq(lines.id, t.salesOrderLineId))
          .innerJoin(orders, eq(orders.id, t.salesOrderId))
          .where(
            and(eq(orders.customerId, customerId), isNotNull(t.fileRejectedAt), inArray(t.status, ['submitted', 'shipped'])),
          )
          .orderBy(desc(t.fileRejectedAt)),
      tx,
    );

    return rows.flatMap(({ rejectedAt, ...row }) => (rejectedAt ? [{ ...row, rejectedAt }] : []));
  }

  // 주문 상세가 보여 줄 자기 인쇄 줄의 진행 상태. 남의 주문 줄 id 는 고객 조건에 걸려 빠진다
  customerLineProgress(customerId: string, channelOrderItemIds: string[], tx?: DbTx): Promise<CustomerLineProgressRow[]> {
    if (channelOrderItemIds.length === 0) return Promise.resolve([]);

    const t = wmsTables.printOrders;
    const lines = wmsTables.salesOrderLines;
    const orders = wmsTables.salesOrders;

    return this.dbService.run(
      (trx) =>
        trx
          .select({
            salesOrderLineId: t.salesOrderLineId,
            channelOrderItemId: lines.channelOrderItemId,
            status: t.status,
            vendorInProduction: t.vendorInProduction,
            trackingNumber: t.trackingNumber,
          })
          .from(t)
          .innerJoin(lines, eq(lines.id, t.salesOrderLineId))
          .innerJoin(orders, eq(orders.id, t.salesOrderId))
          .where(
            and(
              eq(orders.customerId, customerId),
              inArray(lines.channelOrderItemId, channelOrderItemIds),
              inArray(t.status, ['submitted', 'shipped', 'delivered']),
            ),
          ),
      tx,
    );
  }

  forSalesOrder(salesOrderId: string, tx?: DbTx): Promise<PrintOrderRow[]> {
    const t = wmsTables.printOrders;
    return this.dbService.run(
      (trx) => trx.select().from(t).where(eq(t.salesOrderId, salesOrderId)).orderBy(asc(t.createdAt)),
      tx,
    );
  }

  async hasActiveNonPrintLine(salesOrderId: string, tx?: DbTx): Promise<boolean> {
    const lines = wmsTables.salesOrderLines;
    const [row] = await this.dbService.run(
      (trx) =>
        trx
          .select({ id: lines.id })
          .from(lines)
          .where(
            and(
              eq(lines.salesOrderId, salesOrderId),
              sql`NOT ${printLineSql()}`,
              gt(lineRemainingSql(lines.quantity, lines.id), 0),
            ),
          )
          .limit(1),
      tx,
    );

    return !!row;
  }

  // 주문의 모든 라인이 인쇄 외주 라인인가 (창고 출고가 전혀 없는 주문)
  async isAllOutsourced(salesOrderId: string, tx?: DbTx): Promise<boolean> {
    const lines = wmsTables.salesOrderLines;
    const [row] = await this.dbService.run(
      (trx) =>
        trx
          .select({
            total: sql<number>`count(*)::int`,
            warehouse: sql<number>`count(*) filter (where NOT ${printLineSql()})::int`,
          })
          .from(lines)
          .where(eq(lines.salesOrderId, salesOrderId)),
      tx,
    );
    return (row?.total ?? 0) > 0 && (row?.warehouse ?? 0) === 0;
  }

  async summary(staleCancellingBefore: Date, tx?: DbTx): Promise<PrintOrderSummary> {
    const t = wmsTables.printOrders;
    const count = (where: SQL | undefined) => sql<number>`count(*) filter (where ${where})::int`;
    const [row] = await this.dbService.run(
      (trx) =>
        trx
          .select({
            cancelRefused: count(this.tabWhere('cancel_refused', staleCancellingBefore)),
            awaitingPayment: count(this.tabWhere('awaiting_payment', staleCancellingBefore)),
            vendorAttention: count(this.tabWhere('vendor_attention', staleCancellingBefore)),
            testPending: count(this.tabWhere('test_pending', staleCancellingBefore)),
            failed: count(this.tabWhere('failed', staleCancellingBefore)),
            unsupported: count(this.tabWhere('unsupported', staleCancellingBefore)),
            total: sql<number>`count(*)::int`,
          })
          .from(t)
          .innerJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, t.salesOrderId))
          .innerJoin(wmsTables.salesOrderLines, eq(wmsTables.salesOrderLines.id, t.salesOrderLineId)),
      tx,
    );
    return {
      cancelRefused: row?.cancelRefused ?? 0,
      awaitingPayment: row?.awaitingPayment ?? 0,
      vendorAttention: row?.vendorAttention ?? 0,
      testPending: row?.testPending ?? 0,
      failed: row?.failed ?? 0,
      unsupported: row?.unsupported ?? 0,
      total: row?.total ?? 0,
    };
  }

  async list(
    query: PrintOrderListQuery,
    staleCancellingBefore: Date,
    tx?: DbTx,
  ): Promise<{ items: PrintOrderListItem[]; total: number }> {
    const t = wmsTables.printOrders;
    const where = and(this.tabWhere(query.tab, staleCancellingBefore), this.searchWhere(query.q));
    return this.dbService.run(async (trx) => {
      const rows = await this.listSelect(trx)
        .where(where)
        .orderBy(desc(t.createdAt), desc(t.id))
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize);
      const [counted] = await trx
        .select({ total: sql<number>`count(*)::int` })
        .from(t)
        .innerJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, t.salesOrderId))
        .innerJoin(wmsTables.salesOrderLines, eq(wmsTables.salesOrderLines.id, t.salesOrderLineId))
        .where(where);
      return { items: rows.map(toListItem), total: counted?.total ?? 0 };
    }, tx);
  }

  async byLine(salesOrderLineId: string, tx?: DbTx): Promise<PrintOrderListItem | null> {
    const t = wmsTables.printOrders;
    const [row] = await this.dbService.run(
      (trx) => this.listSelect(trx).where(eq(t.salesOrderLineId, salesOrderLineId)),
      tx,
    );
    return row ? toListItem(row) : null;
  }

  // 같은 시안을 여러 번 주문할 수 있어 배열이다. 최신 순
  async byDesign(almondDesignId: string, tx?: DbTx): Promise<PrintOrderListItem[]> {
    const t = wmsTables.printOrders;
    const rows = await this.dbService.run(
      (trx) => this.listSelect(trx).where(eq(t.almondDesignId, almondDesignId)).orderBy(desc(t.createdAt), desc(t.id)),
      tx,
    );
    return rows.map(toListItem);
  }

  async refundNotOpened(printOrderId: string, tx?: DbTx): Promise<boolean> {
    const t = wmsTables.printOrders;
    const [row] = await this.dbService.run(
      (trx) =>
        trx
          .select({ pending: sql<boolean>`${refundNotOpenedSql()}` })
          .from(t)
          .innerJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, t.salesOrderId))
          .innerJoin(wmsTables.salesOrderLines, eq(wmsTables.salesOrderLines.id, t.salesOrderLineId))
          .where(eq(t.id, printOrderId)),
      tx,
    );
    return row?.pending === true;
  }

  async salesLine(salesOrderLineId: string, tx?: DbTx): Promise<PrintSalesLineState | null> {
    const lines = wmsTables.salesOrderLines;
    const orders = wmsTables.salesOrders;
    const [row] = await this.dbService.run(
      (trx) =>
        trx
          .select({ salesOrderStatus: orders.status, quantity: lines.quantity })
          .from(lines)
          .innerJoin(orders, eq(orders.id, lines.salesOrderId))
          .where(eq(lines.id, salesOrderLineId)),
      tx,
    );
    return row ?? null;
  }

  private listSelect(trx: DbTx) {
    const t = wmsTables.printOrders;
    const orders = wmsTables.salesOrders;
    const lines = wmsTables.salesOrderLines;
    return trx
      .select({
        printOrder: t,
        channelOrderId: orders.channelOrderId,
        displayOrderNo: orders.displayOrderNo,
        customerName: orders.customerName,
        customerPhone: orders.customerPhone,
        productName: lines.productName,
        salesCancelFailed: sql<boolean>`${refundNotOpenedSql()}`,
      })
      .from(t)
      .innerJoin(orders, eq(orders.id, t.salesOrderId))
      .innerJoin(lines, eq(lines.id, t.salesOrderLineId))
      .$dynamic();
  }

  // 취소 확인 필요에는 결과를 모른 채 오래 남은 cancelling 행도 넣는다
  private tabWhere(tab: PrintOrderTab, staleCancellingBefore: Date): SQL | undefined {
    const t = wmsTables.printOrders;
    switch (tab) {
      case 'cancel_refused':
        // 결과 미상 cancelling, 인쇄는 취소됐는데 판매주문 줄에 남은 수량이 있는 행, 와우프레스에서 취소된 행도 여기서 사람이 본다
        return or(
          eq(t.status, 'cancel_refused'),
          and(eq(t.status, 'cancelling'), lt(t.updatedAt, staleCancellingBefore)),
          refundNotOpenedSql(),
          and(inArray(t.status, ['shipped', 'delivered']), isNotNull(t.cancelRefusedAt), isNull(t.cancelResolvedAt)),
          and(eq(t.status, 'submitted'), eq(t.lastError, VENDOR_CANCELLED)),
        );
      case 'awaiting_payment':
        // 테스트 주문은 일부러 입금대기에 두므로 테스트 확인대기 탭에서만 본다
        return and(eq(t.status, 'submitted'), eq(t.vendorAwaitingPayment, true), eq(t.testMemo, false));
      case 'vendor_attention':
        return and(
          inArray(t.status, ['submitted', 'shipped']),
          or(
            sql`starts_with(coalesce(${t.lastError}, ''), ${VENDOR_JOB_ERROR_PREFIX})`,
            eq(t.lastError, CUSTOMER_FILE_UNDELIVERED_ERROR),
          ),
        );
      case 'test_pending':
        return and(eq(t.testMemo, true), isNull(t.testConfirmedAt), ne(t.status, 'cancelled'));
      case 'failed':
        return eq(t.status, 'failed');
      case 'unsupported':
        return eq(t.status, 'unsupported');
      case 'all':
        return undefined;
    }
  }

  private searchWhere(q: string): SQL | undefined {
    const term = q.trim();
    if (!term) return undefined;
    const t = wmsTables.printOrders;
    const orders = wmsTables.salesOrders;
    const pattern = `%${escapeLike(term)}%`;
    const phone = phoneDigits(term);
    return or(
      channelOrderNoLike(pattern),
      ilike(orders.displayOrderNo, pattern),
      ilike(orders.customerName, pattern),
      phone.length >= 3 ? sql`${storedPhoneDigits(orders.customerPhone)} LIKE ${`%${phone}%`}` : undefined,
      ilike(t.vendorOrderNumber, pattern),
      ilike(wmsTables.salesOrderLines.productName, pattern),
    );
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function toListItem(row: {
  printOrder: PrintOrderRow;
  channelOrderId: string;
  displayOrderNo: string | null;
  customerName: string | null;
  customerPhone: string | null;
  productName: string;
  salesCancelFailed: boolean;
}): PrintOrderListItem {
  return {
    ...row.printOrder,
    channelOrderId: row.channelOrderId,
    displayOrderNo: row.displayOrderNo,
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    productName: row.productName,
    salesCancelFailed: row.salesCancelFailed === true,
  };
}
