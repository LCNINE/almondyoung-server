import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError } from '@app/shared';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  like,
  lt,
  ne,
  not,
  notInArray,
  or,
  sql,
  type InferSelectModel,
  type SQL,
} from 'drizzle-orm';
import { WAYBILL_TERMINAL_STATUSES } from '../../fulfillment/waybill/waybill.constants';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { channelOrderNoLike } from '../manual-order-input/channel-order-no-like';
import { likeContains } from '../../inventory/sku-field-capture/sku-field-capture.rules';
import { extractDisplayOrderNo } from '../utils/display-order-no.util';
import { kstDayStart } from '../utils/kst-date.util';
import { DeliveryMessageItemDto, DeliveryMessagePageDto } from './dto/delivery-message-response.dto';
import { DeliveryMessagePhraseDto } from './dto/delivery-message-phrase.dto';
import { DeliveryMessageStage, ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';
import { maskEntranceCode } from './mask-entrance-code';

const MAX_PERIOD_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

const SO = wmsTables.salesOrders;
const L = wmsTables.salesOrderLines;
const P = wmsTables.deliveryMessagePhrases;

const deliveryNote = sql<string>`${SO.shippingAddress}->>'deliveryNote'`;
const recipientName = sql<string | null>`${SO.shippingAddress}->>'recipientName'`;

type SalesOrder = InferSelectModel<typeof SO>;

export type DeliveryMessageOrderRow = Pick<
  SalesOrder,
  'displayOrderNo' | 'channelOrderId' | 'salesChannel' | 'orderDate' | 'customerName'
> & { salesOrderId: string; recipientName: string | null; note: string };

export type DeliveryMessageLineRow = Pick<InferSelectModel<typeof L>, 'salesOrderId' | 'productName' | 'quantity'>;

export function deliveryMessagePeriod(from: string, to: string): { start: Date; end: Date } {
  const start = kstDayStart(from);
  const end = new Date(kstDayStart(to).getTime() + DAY_MS);
  const days = (end.getTime() - start.getTime()) / DAY_MS;

  if (days < 1) {
    throw new BadRequestError(`조회 기간이 뒤집혔습니다: ${from} > ${to}`);
  }

  if (days > MAX_PERIOD_DAYS) {
    throw new BadRequestError(`조회 기간은 최대 ${MAX_PERIOD_DAYS}일입니다.`);
  }

  return { start, end };
}

export function assembleDeliveryMessageItems(
  orders: readonly DeliveryMessageOrderRow[],
  lines: readonly DeliveryMessageLineRow[],
): DeliveryMessageItemDto[] {
  const linesByOrder = new Map<string, DeliveryMessageLineRow[]>();

  for (const line of lines) {
    linesByOrder.set(line.salesOrderId, [...(linesByOrder.get(line.salesOrderId) ?? []), line]);
  }

  return orders.map(({ displayOrderNo, channelOrderId, note, ...order }) => {
    const orderLines = linesByOrder.get(order.salesOrderId) ?? [];
    const masked = maskEntranceCode(note.trim());

    return {
      ...order,
      orderNo: displayOrderNo ?? channelOrderId,
      firstProductName: orderLines[0]?.productName ?? null,
      productCount: orderLines.length,
      totalQty: orderLines.reduce((sum, line) => sum + line.quantity, 0),
      note: masked.text,
      entranceHidden: masked.hidden,
    };
  });
}

@Injectable()
export class DeliveryMessageReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
  ) {}

  async listPhrases(tx?: DbTx): Promise<DeliveryMessagePhraseDto[]> {
    return this.dbService.run(
      (trx) => trx.select({ id: P.id, phrase: P.phrase }).from(P).orderBy(asc(P.createdAt), asc(P.id)),
      tx,
    );
  }

  async list(
    query: ListDeliveryMessagesQueryDto,
    canSearchRecipient: boolean,
    tx?: DbTx,
  ): Promise<DeliveryMessagePageDto> {
    const { start, end } = deliveryMessagePeriod(query.from, query.to);

    return this.dbService.run(async (trx) => {
      const highlightPhrases = (await this.listPhrases(trx)).map((item) => item.phrase);
      const base = and(
        gte(SO.orderDate, start),
        lt(SO.orderDate, end),
        ne(SO.status, 'cancelled'),
        sql`${deliveryNote} ~ '[^[:space:]]'`,
        query.salesChannel ? eq(SO.salesChannel, query.salesChannel) : undefined,
        this.stageCondition(trx, query.stage),
        this.keywordCondition(query, canSearchRecipient),
      );
      const highlighted =
        or(...highlightPhrases.map((phrase) => like(deliveryNote, likeContains(phrase)))) ?? sql`false`;

      const [counts] = await trx
        .select({
          total: sql<number>`count(*)::int`,
          highlightedTotal: sql<number>`(count(*) filter (where ${highlighted}))::int`,
        })
        .from(SO)
        .where(base);

      const orders = await trx
        .select({
          salesOrderId: SO.id,
          displayOrderNo: SO.displayOrderNo,
          channelOrderId: SO.channelOrderId,
          salesChannel: SO.salesChannel,
          orderDate: SO.orderDate,
          customerName: SO.customerName,
          recipientName,
          note: deliveryNote,
        })
        .from(SO)
        .where(and(base, query.highlightedOnly ? highlighted : undefined))
        .orderBy(desc(SO.orderDate), desc(SO.id))
        .limit(query.limit)
        .offset(query.offset);

      const lines = orders.length
        ? await trx
            .select({ salesOrderId: L.salesOrderId, productName: L.productName, quantity: L.quantity })
            .from(L)
            .where(
              inArray(
                L.salesOrderId,
                orders.map((order) => order.salesOrderId),
              ),
            )
            .orderBy(asc(L.createdAt), asc(L.id))
        : [];

      return {
        total: counts.total,
        highlightedTotal: counts.highlightedTotal,
        matchedTotal: query.highlightedOnly ? counts.highlightedTotal : counts.total,
        highlightPhrases,
        items: assembleDeliveryMessageItems(orders, lines),
      };
    }, tx);
  }

  private stageCondition(tx: DbTx, stage: DeliveryMessageStage): SQL | undefined {
    if (stage === 'all') {
      return undefined;
    }

    const { waybills, shipmentLines, fulfillmentOrderItems, fulfillmentOrders } = wmsTables;
    const hasLiveWaybill = exists(
      tx
        .select({ one: sql`1` })
        .from(fulfillmentOrders)
        .innerJoin(fulfillmentOrderItems, eq(fulfillmentOrderItems.fulfillmentOrderId, fulfillmentOrders.id))
        .innerJoin(shipmentLines, eq(shipmentLines.fulfillmentOrderItemId, fulfillmentOrderItems.id))
        .innerJoin(waybills, eq(waybills.shipmentId, shipmentLines.shipmentId))
        .where(
          and(eq(fulfillmentOrders.salesOrderId, SO.id), notInArray(waybills.status, [...WAYBILL_TERMINAL_STATUSES])),
        ),
    );

    return stage === 'after_waybill' ? hasLiveWaybill : not(hasLiveWaybill);
  }

  private keywordCondition(query: ListDeliveryMessagesQueryDto, canSearchRecipient: boolean): SQL | undefined {
    const keyword = query.keyword?.trim();

    if (!keyword) {
      return undefined;
    }

    const pattern = likeContains(keyword);
    const displayNo = extractDisplayOrderNo(keyword);
    const orderNo = or(channelOrderNoLike(pattern), displayNo ? eq(SO.displayOrderNo, displayNo) : undefined);
    const recipient = canSearchRecipient ? ilike(recipientName, pattern) : sql`false`;

    switch (query.keywordType) {
      case 'orderNo':
        return orderNo;
      case 'recipient':
        return recipient;
      case 'all':
        return or(orderNo, recipient);
    }
  }
}
