import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import type { CompositionItem } from '../../product-matching/line-composition/line-composition';
import { LineCompositionManager } from '../../product-matching/line-composition/line-composition.manager';
import {
  SendExtraNoRemainingError,
  SendExtraResendLimitError,
  hasPurchasedRemaining,
  purchasedRemainingByLine,
} from './send-extra-remaining';

/** 보낼 것 더하기 한 줄 — 원래 줄을 다시 보내거나(missing·damaged), 새 상품을 덤으로 얹는다(sample·service) */
export type ExtraSendLineSpec =
  | { kind: 'resend'; reason: 'missing' | 'damaged'; sourceLineId: string; quantity: number }
  | {
      kind: 'new';
      reason: 'sample' | 'service';
      variantId: string;
      productName: string;
      quantity: number;
      composition: readonly CompositionItem[];
    };

/**
 * 보낼 것 더하기(CS 허브 PR2c)의 0원 줄을 판매주문에 넣는다. 판매주문 쪽은 `sales_order_lines` 와 구성만 쓴다 —
 * 출고 표(FO 항목·상자)는 관문이 교환 열기와 같은 opener 로 연다.
 *
 * 0원은 여기서만 지켜진다 — DB 가 막지 않는다. K7 이 «더한 줄만 고른 운영자 취소»를 돈 없는 취소로 보는 근거가 이 불변식이다.
 * 판정(그 주문의 줄인가 등)은 관문 미리보기 몫이고, 여기서는 결함이면 Error 를 던진다.
 */
@Injectable()
export class ExtraSendLineCreator {
  constructor(private readonly lineCompositions: LineCompositionManager) {}

  /**
   * 판매주문 행을 잠그고 spec 마다 0원 줄을 넣는다. 넣은 줄 id 를 spec 순서대로 돌려준다.
   * 닫힌 주문(취소·기한 지남)은 잠근 뒤에 다시 거절한다 — 관문 미리보기의 판정은 잠그지 않고 읽고, 고객 취소·채널 취소·관리자
   * 취소 문은 관문 advisory 잠금을 쥐지 않으므로 그 사이에 전체 취소가 커밋될 수 있다(그대로 가면 취소된 주문에 상자가 열린다)
   */
  async create(tx: DbTx, salesOrderId: string, specs: readonly ExtraSendLineSpec[]): Promise<string[]> {
    const [order] = await tx
      .select({ id: wmsTables.salesOrders.id, status: wmsTables.salesOrders.status })
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, salesOrderId))
      .for('update');
    if (!order) throw new Error(`Sales order not found: ${salesOrderId}`);
    if (order.status === 'cancelled' || order.status === 'timeout') {
      throw new ConflictError('취소되었거나 기한이 지난 주문에는 보낼 것을 더할 수 없습니다');
    }

    const remainingByLine = await purchasedRemainingByLine(tx, salesOrderId);
    if (!hasPurchasedRemaining(remainingByLine)) throw new SendExtraNoRemainingError();

    const createdIds: string[] = [];
    for (const spec of specs) {
      if (spec.kind === 'resend') {
        const remaining = remainingByLine.get(spec.sourceLineId);
        if (remaining !== undefined && spec.quantity > remaining) throw new SendExtraResendLimitError(remaining);
      }

      createdIds.push(
        spec.kind === 'resend'
          ? await this.createResend(tx, salesOrderId, spec)
          : await this.createNew(tx, salesOrderId, spec),
      );
    }
    return createdIds;
  }

  private async createResend(
    tx: DbTx,
    salesOrderId: string,
    spec: Extract<ExtraSendLineSpec, { kind: 'resend' }>,
  ): Promise<string> {
    const lines = wmsTables.salesOrderLines;
    const [source] = await tx
      .select({
        variantId: lines.variantId,
        productName: lines.productName,
        fulfillmentKind: lines.fulfillmentKind,
        requiresShipping: lines.requiresShipping,
        channelProductId: lines.channelProductId,
      })
      .from(lines)
      .where(and(eq(lines.id, spec.sourceLineId), eq(lines.salesOrderId, salesOrderId)))
      .limit(1);
    if (!source)
      throw new Error(`Resend source line ${spec.sourceLineId} is not a line of sales order ${salesOrderId}`);
    const [created] = await tx
      .insert(lines)
      .values({
        salesOrderId,
        variantId: source.variantId,
        productName: source.productName,
        fulfillmentKind: source.fulfillmentKind,
        requiresShipping: source.requiresShipping,
        channelProductId: source.channelProductId,
        quantity: spec.quantity,
        unitPrice: 0,
        totalPrice: 0,
        channelOrderItemId: null,
        extraSendReason: spec.reason,
        resendOfLineId: spec.sourceLineId,
      })
      .returning({ id: lines.id });
    await this.lineCompositions.copyFrozen({ sourceLineId: spec.sourceLineId, targetLineId: created.id }, tx);
    return created.id;
  }

  private async createNew(
    tx: DbTx,
    salesOrderId: string,
    spec: Extract<ExtraSendLineSpec, { kind: 'new' }>,
  ): Promise<string> {
    const [created] = await tx
      .insert(wmsTables.salesOrderLines)
      .values({
        salesOrderId,
        variantId: spec.variantId,
        productName: spec.productName,
        fulfillmentKind: 'physical',
        requiresShipping: true,
        channelProductId: null,
        quantity: spec.quantity,
        unitPrice: 0,
        totalPrice: 0,
        channelOrderItemId: null,
        extraSendReason: spec.reason,
        resendOfLineId: null,
      })
      .returning({ id: wmsTables.salesOrderLines.id });
    await this.lineCompositions.freezeFromMatching([{ salesOrderLineId: created.id, items: spec.composition }], tx);
    return created.id;
  }
}
