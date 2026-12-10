import { Injectable } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { DbService } from '@app/db';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { analyticsSchema, factCustomerOrders, factOrderEvents, factWalletRefunds } from '../../schema';
import { DbTx } from '../../db.types';

export interface CustomerOrderFact {
  salesChannel: string;
  externalOrderId: string;
  orderId: string;
  customerId: string | null;
  walletIntentId: string | null;
  originalAmount: number;
  orderedAt: Date;
}

export interface OrderCancellationFact {
  salesChannel: string | null;
  externalOrderId: string | null;
  orderId: string;
  cancelledAt: Date;
}

export interface WalletRefundFact {
  refundId: string;
  intentId: string;
  userId: string | null;
  amount: number;
  status: string;
  occurredAt: Date;
}

/** 고객별 구매 지표의 원천 행을 쓴다. 같은 메시지가 다시 와도 결과가 같다(키 충돌은 무시). */
@Injectable()
export class CustomerPurchaseFactsService {
  constructor(
    @InjectTypedDb<typeof analyticsSchema>()
    private readonly dbService: DbService<typeof analyticsSchema>,
  ) {}

  /**
   * 취소가 주문보다 먼저 소비됐으면(재처리·재배달) 그 취소는 이벤트 표에만 남아 있다 — 주문 행을 넣은 뒤 그걸로 취소 시각을 채운다.
   * 부분 취소(`cancelledLines`)는 주문을 지우지 않는다. 취소 이벤트는 채널·주문번호를 payload 에만 싣는다.
   */
  async recordOrder(fact: CustomerOrderFact, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      await trx.insert(factCustomerOrders).values(fact).onConflictDoNothing();
      const payload = factOrderEvents.payload;
      const earlyCancelledAt = trx
        // 칸은 UTC 벽시계(timestamp)다 — 세션 시간대에 기대지 않게 payload 의 ISO 시각을 UTC 로 바꿔 비교·저장한다.
        .select({
          at: sql`min(coalesce(((${payload}->>'cancelledAt')::timestamptz AT TIME ZONE 'UTC'), ${factOrderEvents.occurredAt}))`,
        })
        .from(factOrderEvents)
        .where(
          and(
            eq(factOrderEvents.messageType, 'OrderCancelled'),
            sql`${payload}->'cancelledLines' IS NULL`,
            // markCancelled 와 같은 찾기 — 채널·주문번호가 다 있으면 그 둘로만, 아니면 주문 id 로만.
            or(
              and(
                sql`${payload}->>'salesChannel' = ${fact.salesChannel}`,
                sql`${payload}->>'externalOrderId' = ${fact.externalOrderId}`,
              ),
              and(
                sql`(${payload}->>'salesChannel' IS NULL OR ${payload}->>'externalOrderId' IS NULL)`,
                eq(factOrderEvents.orderId, fact.orderId),
              ),
            ),
          ),
        );
      await trx
        .update(factCustomerOrders)
        .set({ cancelledAt: sql`(${earlyCancelledAt})` })
        .where(
          and(
            eq(factCustomerOrders.salesChannel, fact.salesChannel),
            eq(factCustomerOrders.externalOrderId, fact.externalOrderId),
            isNull(factCustomerOrders.cancelledAt),
            sql`(${earlyCancelledAt}) IS NOT NULL`,
          ),
        );
    }, tx);
  }

  /**
   * 채널·주문번호가 함께 오면 그 키로만 찾는다(다른 채널의 같은 주문번호를 건드리지 않는다).
   * 채널 키가 없는 옛 취소 메시지는 주문 id 로만 찾는다. 처음 찍힌 취소 시각을 지킨다.
   */
  async markCancelled(fact: OrderCancellationFact, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      const sameOrder =
        fact.salesChannel && fact.externalOrderId
          ? and(eq(factCustomerOrders.salesChannel, fact.salesChannel), eq(factCustomerOrders.externalOrderId, fact.externalOrderId))
          : eq(factCustomerOrders.orderId, fact.orderId);
      await trx
        .update(factCustomerOrders)
        .set({ cancelledAt: fact.cancelledAt })
        .where(and(sameOrder, isNull(factCustomerOrders.cancelledAt)));
    }, tx);
  }

  async recordRefund(fact: WalletRefundFact, tx?: DbTx): Promise<void> {
    if (fact.status !== 'SUCCEEDED') return;
    await this.dbService.run(async (trx) => {
      await trx
        .insert(factWalletRefunds)
        .values({
          refundId: fact.refundId,
          intentId: fact.intentId,
          userId: fact.userId === '' ? null : fact.userId,
          amount: fact.amount,
          occurredAt: fact.occurredAt,
        })
        .onConflictDoNothing();
    }, tx);
  }

  /** 영구 삭제된 회원과 구매 기록의 연결을 끊는다. 금액은 익명으로 남아 전체 합계에 쓰인다. */
  async forgetCustomer(userId: string, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      await trx.update(factCustomerOrders).set({ customerId: null }).where(eq(factCustomerOrders.customerId, userId));
      await trx.update(factWalletRefunds).set({ userId: null }).where(eq(factWalletRefunds.userId, userId));
    }, tx);
  }
}
