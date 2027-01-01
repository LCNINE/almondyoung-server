import { Injectable, Logger } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { ApplicationException, ConflictError } from '@app/shared';
import { DbTx, RefundWaitHold, SalesOrderRefundWait, wmsSchema } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { StoreSalesOrdersService } from '../../sales-order/services/store-sales-orders.service';
import { RefundWaitState, WalletRefundClient } from '../../sales-order/services/wallet-refund.client';
import { SHIP_HOLD_INDEFINITE_DATE, shipHoldUntilFromDate } from '../stock-hold/ship-hold-date';
import { RefundWaitDto } from './refund-wait.dto';
import { RefundWaitRepository } from './refund-wait.repository';

export const REFUND_HOLD_REASON = '전액 환불 처리 중';

const MINUTE_MS = 60_000;
/** 보류를 건 뒤 이만큼 지나도 Wallet 에 환불이 없으면 보내지 않은 것으로 본다 */
export const NOT_SENT_AFTER_MS = 10 * MINUTE_MS;
/** 첫 한 시간은 1분마다, 그 뒤로는 5분마다 Wallet 에 묻는다 */
const FAST_CHECK_MS = 60 * MINUTE_MS;
const SLOW_INTERVAL_MS = 5 * MINUTE_MS;
/** 방금 보낸 환불은 Wallet 에 아직 안 보일 수 있다. 그동안은 사람이 보류를 풀지 못한다 */
export const RELEASE_GRACE_MS = 2 * MINUTE_MS;
/** 보류를 푼 뒤에도 이만큼은 늦게 나간 환불이 있는지 본다 */
export const LATE_REFUND_WATCH_MS = 24 * 60 * MINUTE_MS;
const BATCH_LIMIT = 50;
const RUN_BUDGET_MS = 40_000;

const SHIPPED_STATUSES: ReadonlySet<string> = new Set(['shipped', 'delivered']);
/** 더 멈추거나 취소할 것이 없는 주문 */
const DONE_STATUSES: ReadonlySet<string> = new Set([...SHIPPED_STATUSES, 'cancelled', 'timeout']);

type Outcome = NonNullable<SalesOrderRefundWait['outcome']>;

/**
 * 전액 환불이 끝나기 전에 상자가 나가지 않게 멈추고, 끝나면 주문을 취소한다.
 * 환불을 보내기 «전»에 기록과 보류를 남기므로 화면이 중간에 닫혀도 크론이 이어서 끝낸다.
 * Wallet 과 주문 취소는 트랜잭션 밖에서 부른다. 취소는 결제마다 같은 키라 다시 불러도 한 번이다.
 */
@Injectable()
export class RefundWaitManager {
  private readonly logger = new Logger(RefundWaitManager.name);

  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly repository: RefundWaitRepository,
    private readonly wallet: WalletRefundClient,
    private readonly storeSalesOrders: StoreSalesOrdersService,
    private readonly audit: AuditService,
  ) {}

  /** 멈추거나 취소할 주문이 없으면 null — 환불은 그대로 진행하면 된다. */
  start(intentId: string, actorId: string, tx?: DbTx): Promise<RefundWaitDto | null> {
    return this.dbService.run(async (trx) => {
      const order = await this.repository.lockOrderOfIntent(trx, intentId);
      if (!order || DONE_STATUSES.has(order.status)) return null;

      const now = new Date();
      const inserted = await this.repository.insertIfNoneOpen(trx, {
        salesOrderId: order.id,
        walletIntentId: intentId,
        requestedBy: actorId,
        requestedAt: now,
      });
      const wait = await this.repository.lockOpenOfOrder(trx, order.id);
      if (!wait) throw new ConflictError('환불 상태가 방금 바뀌었습니다. 다시 시도해 주세요.');
      if (!inserted) await this.repository.update(trx, wait.id, { lastRequestedAt: now, nextCheckAt: now });
      await this.holdNewOrders(trx, wait, actorId);
      return this.viewOf(trx, intentId);
    }, tx);
  }

  view(intentId: string, tx?: DbTx): Promise<RefundWaitDto | null> {
    return this.dbService.run((trx) => this.viewOf(trx, intentId), tx);
  }

  async check(intentId: string): Promise<RefundWaitDto | null> {
    const wait = await this.dbService.run((trx) => this.repository.latestOfIntent(trx, intentId));
    if (wait) await this.settle(wait);
    return this.view(intentId);
  }

  /** 환불하지 않기로 했을 때 사람이 그만둔다. 돈이 나가는 중이거나 나갔으면 그만둘 수 없다. */
  async release(intentId: string, actorId: string): Promise<RefundWaitDto | null> {
    const wait = await this.dbService.run((trx) => this.repository.latestOfIntent(trx, intentId));
    if (!wait || wait.outcome !== null) return this.view(intentId);

    const state = await this.wallet.refundWaitState(wait.walletIntentId, wait.lastRequestedAt);
    if (state === 'unknown') throw new ConflictError('환불 상태를 확인하지 못했습니다. 잠시 뒤 다시 눌러 주세요.');
    if (state === 'pending') throw new ConflictError('환불이 아직 처리 중이라 보류를 풀 수 없습니다.');
    if (state === 'completed') throw new ConflictError('환불이 끝난 결제입니다. 주문은 취소로 처리됩니다.');

    // 앞서 실패한 환불이 보여도 새로 누른 환불이 오는 중일 수 있다
    if (Date.now() - wait.lastRequestedAt.getTime() < RELEASE_GRACE_MS) {
      throw new ConflictError('방금 누른 환불이 들어왔는지 확인하는 중입니다. 2분 뒤 다시 눌러 주세요.');
    }

    return this.dbService.run(async (trx) => {
      const open = await this.repository.lockOpen(trx, wait.id);
      if (open) {
        if (open.lastRequestedAt.getTime() !== wait.lastRequestedAt.getTime()) {
          throw new ConflictError('방금 환불을 다시 요청했습니다. 상태를 확인한 뒤 다시 눌러 주세요.');
        }
        await this.close(trx, open, 'released', state, actorId);
      }
      return this.viewOf(trx, intentId);
    });
  }

  /** 지금 DB 의 기다림을 오래 안 본 것부터 확인한다. 하나가 실패해도 나머지는 간다. */
  async settleDue(now: Date = new Date()): Promise<number> {
    const deadline = Date.now() + RUN_BUDGET_MS;
    const due = await this.dbService.run((trx) => this.repository.due(trx, now, BATCH_LIMIT));
    let closed = 0;
    for (const wait of due) {
      if (Date.now() > deadline) break;
      try {
        if (await this.settle(wait)) closed += 1;
      } catch (error) {
        this.logger.error(
          `환불 대기 확인 실패 (wait=${wait.id}): ${error instanceof Error ? error.message : String(error)}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }
    return closed;
  }

  /** 기다림이 끝났으면 true */
  private async settle(wait: SalesOrderRefundWait): Promise<boolean> {
    if (wait.outcome !== null) {
      const reopened = await this.reopenIfRefundedLate(wait);
      return reopened ? this.settle(reopened) : false;
    }

    const orderStatus = await this.dbService.run((trx) => this.repository.orderStatus(trx, wait.salesOrderId));
    if (orderStatus === 'cancelled') return this.finish(wait, 'cancelled', wait.refundState);

    const state = await this.wallet.refundWaitState(wait.walletIntentId, wait.requestedAt);
    if (state === 'completed') return this.cancelOrder(wait);
    if (state !== 'pending' && state !== 'unknown' && orderStatus !== null && SHIPPED_STATUSES.has(orderStatus)) {
      return this.finish(wait, 'shipped', state);
    }

    return this.dbService.run(async (trx) => {
      const open = await this.repository.lockOpen(trx, wait.id);
      if (!open) return true;

      const now = new Date();
      if (state === 'not_sent' && now.getTime() - open.lastRequestedAt.getTime() >= NOT_SENT_AFTER_MS) {
        await this.close(trx, open, 'not_sent', state, open.requestedBy);
        return true;
      }
      await this.holdNewOrders(trx, open, open.requestedBy);
      await this.repository.update(trx, open.id, {
        refundState: state,
        lastError: null,
        nextCheckAt: this.nextCheck(open, now),
      });
      return false;
    });
  }

  /** 보류를 푼 뒤에 환불이 나갔으면 다시 기다린다. 풀었던 보류도 새로 건다. */
  private async reopenIfRefundedLate(wait: SalesOrderRefundWait): Promise<SalesOrderRefundWait | null> {
    if (wait.nextCheckAt === null) return null;
    const state = await this.wallet.refundWaitState(wait.walletIntentId, wait.requestedAt);
    const refunded = state === 'pending' || state === 'completed';

    return this.dbService.run(async (trx) => {
      // 새로 시작하는 쪽과 같은 순서로 잠근다
      const order = await this.repository.lockOrderOfIntent(trx, wait.walletIntentId);
      const closed = await this.repository.lockWait(trx, wait.id);
      if (!closed || closed.outcome === null || closed.nextCheckAt === null) return null;

      const now = new Date();
      const superseded =
        !order || order.status === 'cancelled' || (await this.repository.hasOpen(trx, closed.salesOrderId));
      if (superseded || !refunded) {
        const watching = !superseded && now.getTime() - (closed.closedAt ?? now).getTime() < LATE_REFUND_WATCH_MS;
        await this.repository.update(trx, closed.id, {
          nextCheckAt: watching ? new Date(now.getTime() + SLOW_INTERVAL_MS) : null,
        });
        return null;
      }

      const reopened = {
        outcome: null,
        closedAt: null,
        holds: [],
        refundState: state,
        lastRequestedAt: now,
        nextCheckAt: now,
      };
      await this.repository.update(trx, closed.id, reopened);
      const open: SalesOrderRefundWait = { ...closed, ...reopened };
      await this.holdNewOrders(trx, open, open.requestedBy);
      return this.repository.lockOpen(trx, closed.id);
    });
  }

  private async cancelOrder(wait: SalesOrderRefundWait): Promise<boolean> {
    try {
      const result = await this.storeSalesOrders.cancelByWalletIntentAfterRefund(wait.walletIntentId);
      return await this.finish(wait, result.skipped === 'already_shipped' ? 'shipped' : 'cancelled', 'completed');
    } catch (error) {
      // 돈은 이미 나갔으니 보류는 그대로 두고 다시 시도한다
      this.logger.error(
        `환불 뒤 주문 취소 실패 (wait=${wait.id}): ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      await this.dbService.run(async (trx) => {
        const open = await this.repository.lockOpen(trx, wait.id);
        if (!open) return;
        await this.repository.update(trx, open.id, {
          refundState: 'completed',
          lastError: error instanceof ApplicationException ? error.message : '주문 취소를 처리하지 못했습니다.',
          nextCheckAt: this.nextCheck(open, new Date()),
        });
      });
      return false;
    }
  }

  private finish(wait: SalesOrderRefundWait, outcome: Outcome, state: RefundWaitState): Promise<boolean> {
    return this.dbService.run(async (trx) => {
      const open = await this.repository.lockOpen(trx, wait.id);
      if (open) await this.close(trx, open, outcome, state, open.requestedBy);
      return true;
    });
  }

  private async close(
    trx: DbTx,
    wait: SalesOrderRefundWait,
    outcome: Outcome,
    refundState: RefundWaitState,
    actorId: string,
  ): Promise<void> {
    const at = new Date();
    const cleared = await this.repository.clearHolds(trx, wait.holds, at);
    const lateRefundPossible = outcome === 'released' || outcome === 'not_sent';
    await this.repository.update(trx, wait.id, {
      outcome,
      refundState,
      closedAt: at,
      lastError: null,
      nextCheckAt: lateRefundPossible ? new Date(at.getTime() + SLOW_INTERVAL_MS) : null,
    });
    await this.audit.logUserActionRequired(
      'sales_order.refund_wait_close',
      'fulfillment',
      `sales_order.refund_wait_close ${wait.salesOrderId}`,
      { userId: actorId },
      { salesOrderId: wait.salesOrderId, outcome, refundState, fulfillmentOrderIds: cleared },
      trx,
    );
  }

  /** 우리가 아직 건 적 없는 출고주문만 보류한다 — 사람이 푼 보류를 다시 걸지 않는다. */
  private async holdNewOrders(trx: DbTx, wait: SalesOrderRefundWait, actorId: string): Promise<void> {
    const mine = new Set(wait.holds.map((hold) => hold.fulfillmentOrderId));
    const orders = await this.repository.lockFulfillmentOrders(trx, wait.salesOrderId);
    const targets = orders.filter((order) => !order.holdActive && !mine.has(order.id)).map((order) => order.id);
    if (targets.length === 0) return;

    const at = new Date();
    await this.repository.setHold(trx, targets, {
      until: shipHoldUntilFromDate(SHIP_HOLD_INDEFINITE_DATE),
      reason: REFUND_HOLD_REASON,
      at,
    });
    const added: RefundWaitHold[] = targets.map((id) => ({ fulfillmentOrderId: id, setAt: at.toISOString() }));
    await this.repository.update(trx, wait.id, { holds: [...wait.holds, ...added] });
    await this.audit.logUserActionRequired(
      'sales_order.refund_wait_hold',
      'fulfillment',
      `sales_order.refund_wait_hold ${wait.salesOrderId}`,
      { userId: actorId },
      { salesOrderId: wait.salesOrderId, fulfillmentOrderIds: targets, reason: REFUND_HOLD_REASON },
      trx,
    );
  }

  private nextCheck(wait: SalesOrderRefundWait, now: Date): Date {
    const fast = now.getTime() - wait.lastRequestedAt.getTime() < FAST_CHECK_MS;
    // 크론이 1분마다 깨므로 빠른 쪽은 바로 다음 차례에 다시 본다
    return fast ? now : new Date(now.getTime() + SLOW_INTERVAL_MS);
  }

  private async viewOf(trx: DbTx, intentId: string): Promise<RefundWaitDto | null> {
    const wait = await this.repository.latestOfIntent(trx, intentId);
    if (!wait) return null;
    const stop = await this.repository.stopState(trx, wait.salesOrderId);
    return {
      salesOrderId: wait.salesOrderId,
      requestedAt: wait.requestedAt.toISOString(),
      refundState: wait.refundState,
      outcome: wait.outcome,
      lastError: wait.lastError,
      ...stop,
    };
  }
}
