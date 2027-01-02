import { Injectable, Logger } from '@nestjs/common';
import { InjectTypedDb } from '@app/db/decorators';
import { DbService } from '@app/db';
import { DbTx, FulfillmentOrderCreationBacklog, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { FulfillmentWorkflowGate } from '../services/fulfillment-workflow-gate.service';

export type FulfillmentCreationMissingLine = {
  salesOrderLineId: string;
  variantId: string;
  reason: string;
};

export type FulfillmentBacklogEnqueueContext = {
  eventOccurredAt: string | Date | null | undefined;
  isNewSalesOrder: boolean;
};

const OPEN_BACKLOG_STATUSES = ['pending', 'failed', 'processing', 'awaiting_matching'] as const;

@Injectable()
export class FulfillmentOrderCreationBacklogService {
  private readonly logger = new Logger(FulfillmentOrderCreationBacklogService.name);

  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly workflowGate: FulfillmentWorkflowGate,
  ) {}

  private get db() {
    return this.dbService.db;
  }

  async enqueueForSalesOrder(
    salesOrderId: string,
    contextOrTx?: FulfillmentBacklogEnqueueContext | DbTx,
    tx?: DbTx,
  ): Promise<FulfillmentOrderCreationBacklog | undefined> {
    const context = this.isEnqueueContext(contextOrTx)
      ? contextOrTx
      : { eventOccurredAt: undefined, isNewSalesOrder: true };
    const transaction = this.isEnqueueContext(contextOrTx) ? tx : contextOrTx;

    if (!this.workflowGate.shouldEnqueueFo(context.eventOccurredAt, context.isNewSalesOrder)) {
      return undefined;
    }

    return this.dbService.run(async (trx) => {
      const [inserted] = await trx
        .insert(wmsTables.fulfillmentOrderCreationBacklogs)
        .values({
          salesOrderId,
          status: 'pending',
          waitingVariantIds: [],
          failureReason: null,
          failureDetails: null,
          nextAttemptAt: new Date(),
        })
        .onConflictDoNothing({ target: wmsTables.fulfillmentOrderCreationBacklogs.salesOrderId })
        .returning();

      if (inserted) {
        return inserted;
      }

      return trx.query.fulfillmentOrderCreationBacklogs.findFirst({
        where: eq(wmsTables.fulfillmentOrderCreationBacklogs.salesOrderId, salesOrderId),
      });
    }, transaction);
  }

  async findById(id: string, tx?: DbTx): Promise<FulfillmentOrderCreationBacklog | undefined> {
    return this.dbService.run(
      (trx) =>
        trx.query.fulfillmentOrderCreationBacklogs.findFirst({
          where: eq(wmsTables.fulfillmentOrderCreationBacklogs.id, id),
        }),
      tx,
    );
  }

  async findBySalesOrderId(salesOrderId: string, tx?: DbTx): Promise<FulfillmentOrderCreationBacklog | undefined> {
    return this.dbService.run(async (trx) => {
      const [row] = await trx
        .select()
        .from(wmsTables.fulfillmentOrderCreationBacklogs)
        .where(eq(wmsTables.fulfillmentOrderCreationBacklogs.salesOrderId, salesOrderId))
        .limit(1);
      return row;
    }, tx);
  }

  async claimPending(limit = 20): Promise<FulfillmentOrderCreationBacklog[]> {
    if (!this.workflowGate.shouldRunFoCreation()) {
      return [];
    }

    return this.db.transaction(async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        SELECT id
        FROM ${wmsTables.fulfillmentOrderCreationBacklogs}
        WHERE (
          (status = 'pending' OR (status = 'failed' AND failure_reason IS DISTINCT FROM 'WalletRefundReviewRequired'))
          AND next_attempt_at <= NOW()
        )
        OR (
          status = 'processing'
          AND locked_at < NOW() - INTERVAL '5 minutes'
        )
        ORDER BY created_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `);

      const ids = rows.map((row) => row.id);
      if (ids.length === 0) {
        return [];
      }

      return tx
        .update(wmsTables.fulfillmentOrderCreationBacklogs)
        .set({
          status: 'processing',
          attempts: sql`${wmsTables.fulfillmentOrderCreationBacklogs.attempts} + 1`,
          lockedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(inArray(wmsTables.fulfillmentOrderCreationBacklogs.id, ids))
        .returning();
    });
  }

  async markCompleted(backlogId: string, fulfillmentOrderId: string, tx?: DbTx) {
    return this.updateTerminal(backlogId, 'completed', fulfillmentOrderId, tx);
  }

  async markNotRequired(backlogId: string, tx?: DbTx) {
    return this.updateTerminal(backlogId, 'not_required', null, tx);
  }

  /** Wallet 정본이 전액 환불을 확인했다. FO는 만들지 않고 취소 확인만 정체 보드에 남긴다. */
  async markNotRequiredForWalletRefund(backlogId: string, tx?: DbTx) {
    return this.dbService.run(
      (trx) =>
        trx
          .update(wmsTables.fulfillmentOrderCreationBacklogs)
          .set({
            status: 'not_required',
            failureReason: 'WalletFullyRefunded',
            failureDetails: null,
            waitingVariantIds: [],
            lockedAt: null,
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wmsTables.fulfillmentOrderCreationBacklogs.id, backlogId),
              eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'processing'),
            ),
          )
          .returning(),
      tx,
    );
  }

  /** 다섯 번째 모름부터 자동 재시도를 멈춘다. 원인과 연속 횟수는 DB에 남는다. */
  async markWalletUnknown(backlogId: string, walletUnknownAttempts: number, tx?: DbTx) {
    const reviewRequired = walletUnknownAttempts >= 5;

    return this.dbService.run(
      (trx) =>
        trx
          .update(wmsTables.fulfillmentOrderCreationBacklogs)
          .set({
            status: 'failed',
            failureReason: reviewRequired ? 'WalletRefundReviewRequired' : 'WalletRefundStateUnknown',
            failureDetails: { walletUnknownAttempts },
            nextAttemptAt: this.calculateNextAttempt(walletUnknownAttempts),
            lockedAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wmsTables.fulfillmentOrderCreationBacklogs.id, backlogId),
              eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'processing'),
            ),
          )
          .returning(),
      tx,
    );
  }

  /** 환불이 진행 중이면 완료 여부가 정해질 때까지 출고를 보류한다. */
  /** 전액 환불이 끝나기를 기다리는 주문인가. 판매주문을 잠근 뒤에 물어야 기다림의 시작과 엇갈리지 않는다 */
  async isWaitingForFullRefund(salesOrderId: string, tx: DbTx): Promise<boolean> {
    const [row] = await tx
      .select({ id: wmsTables.salesOrderRefundWaits.id })
      .from(wmsTables.salesOrderRefundWaits)
      .where(
        and(
          eq(wmsTables.salesOrderRefundWaits.salesOrderId, salesOrderId),
          isNull(wmsTables.salesOrderRefundWaits.outcome),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async markWalletPending(backlogId: string, attempts: number, tx?: DbTx) {
    return this.dbService.run(
      (trx) =>
        trx
          .update(wmsTables.fulfillmentOrderCreationBacklogs)
          .set({
            status: 'failed',
            failureReason: 'WalletRefundPendingBeforeFulfillment',
            failureDetails: null,
            nextAttemptAt: this.calculateNextAttempt(attempts),
            lockedAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wmsTables.fulfillmentOrderCreationBacklogs.id, backlogId),
              eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'processing'),
            ),
          )
          .returning(),
      tx,
    );
  }

  /** 담당자가 Wallet 복구를 확인한 뒤 같은 주문을 다시 판정한다. 다른 실패나 종결은 건드리지 않는다. */
  async requeueWalletReview(salesOrderId: string, tx?: DbTx): Promise<number> {
    return this.requeueWalletReviewsMatching(salesOrderId, tx);
  }

  /** 같은 CAS 조건으로 현재 테넌트의 수동 확인 대기 전부를 다시 판정한다. */
  async requeueAllWalletReviews(tx?: DbTx): Promise<number> {
    return this.requeueWalletReviewsMatching(undefined, tx);
  }

  private async requeueWalletReviewsMatching(salesOrderId: string | undefined, tx?: DbTx): Promise<number> {
    if (!this.workflowGate.shouldRunFoCreation()) return 0;

    const where = and(
      ...(salesOrderId ? [eq(wmsTables.fulfillmentOrderCreationBacklogs.salesOrderId, salesOrderId)] : []),
      eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'failed'),
      eq(wmsTables.fulfillmentOrderCreationBacklogs.failureReason, 'WalletRefundReviewRequired'),
    );

    const updated = await this.dbService.run(
      (trx) =>
        trx
          .update(wmsTables.fulfillmentOrderCreationBacklogs)
          .set({
            status: 'pending',
            failureReason: null,
            failureDetails: null,
            nextAttemptAt: new Date(),
            lockedAt: null,
            updatedAt: new Date(),
          })
          .where(where)
          .returning({ id: wmsTables.fulfillmentOrderCreationBacklogs.id }),
      tx,
    );

    return updated.length;
  }

  async markAwaitingMatching(backlogId: string, missingLines: FulfillmentCreationMissingLine[], tx?: DbTx) {
    const waitingVariantIds = [...new Set(missingLines.map((line) => line.variantId))];

    return this.dbService.run(
      (trx) =>
        trx
          .update(wmsTables.fulfillmentOrderCreationBacklogs)
          .set({
            status: 'awaiting_matching',
            waitingVariantIds,
            failureReason: 'PRODUCT_SKU_MATCHING_REQUIRED',
            failureDetails: { missingLines },
            lockedAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wmsTables.fulfillmentOrderCreationBacklogs.id, backlogId),
              eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'processing'),
            ),
          )
          .returning(),
      tx,
    );
  }

  async markFailed(backlogId: string, attempts: number, error: unknown, tx?: DbTx) {
    const nextAttemptAt = this.calculateNextAttempt(attempts);
    const details = this.serializeError(error);

    return this.dbService.run(
      (trx) =>
        trx
          .update(wmsTables.fulfillmentOrderCreationBacklogs)
          .set({
            status: 'failed',
            waitingVariantIds: [],
            failureReason: details.name,
            failureDetails: details,
            nextAttemptAt,
            lockedAt: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wmsTables.fulfillmentOrderCreationBacklogs.id, backlogId),
              eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'processing'),
            ),
          )
          .returning(),
      tx,
    );
  }

  async closeOpenForSalesOrder(salesOrderId: string, tx?: DbTx): Promise<number> {
    const result = await this.closeOpenForSalesOrderDetailed(salesOrderId, tx);
    return result.closedCount;
  }

  async closeOpenForSalesOrderDetailed(
    salesOrderId: string,
    tx?: DbTx,
  ): Promise<{ closedCount: number; backlogIds: string[] }> {
    return this.dbService.run(async (trx) => {
      const updated = await trx
        .update(wmsTables.fulfillmentOrderCreationBacklogs)
        .set({
          status: 'not_required',
          waitingVariantIds: [],
          failureReason: null,
          failureDetails: null,
          lockedAt: null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(wmsTables.fulfillmentOrderCreationBacklogs.salesOrderId, salesOrderId),
            inArray(wmsTables.fulfillmentOrderCreationBacklogs.status, [...OPEN_BACKLOG_STATUSES]),
          ),
        )
        .returning({ id: wmsTables.fulfillmentOrderCreationBacklogs.id });

      if (updated.length > 0) {
        this.logger.log(`Closed ${updated.length} fulfillment creation backlog(s) for cancelled order ${salesOrderId}`);
      }

      return { closedCount: updated.length, backlogIds: updated.map((row) => row.id) };
    }, tx);
  }

  async wakeBacklogsWaitingForVariant(variantId: string, tx?: DbTx): Promise<number> {
    if (!this.workflowGate.shouldRunFoCreation()) {
      return 0;
    }

    return this.dbService.run(async (trx) => {
      const updated = await trx
        .update(wmsTables.fulfillmentOrderCreationBacklogs)
        .set({
          status: 'pending',
          waitingVariantIds: [],
          failureReason: null,
          failureDetails: null,
          nextAttemptAt: new Date(),
          lockedAt: null,
          updatedAt: new Date(),
        })
        .where(
          sql`
          (
            ${wmsTables.fulfillmentOrderCreationBacklogs.status} = 'awaiting_matching'
            AND ${wmsTables.fulfillmentOrderCreationBacklogs.waitingVariantIds} ? ${variantId}
          )
          OR (
            ${wmsTables.fulfillmentOrderCreationBacklogs.status} = 'processing'
            AND EXISTS (
              SELECT 1
              FROM ${wmsTables.salesOrderLines}
              WHERE ${wmsTables.salesOrderLines.salesOrderId} =
                ${wmsTables.fulfillmentOrderCreationBacklogs.salesOrderId}
              AND ${wmsTables.salesOrderLines.variantId} = ${variantId}
            )
          )
        `,
        )
        .returning({ id: wmsTables.fulfillmentOrderCreationBacklogs.id });

      if (updated.length > 0) {
        this.logger.log(`Requeued ${updated.length} fulfillment creation backlog(s) for variant ${variantId}`);
      }

      return updated.length;
    }, tx);
  }

  /**
   * 주문 하나의 매칭 대기를 깨운다 — 리컨실러 12번 규칙 전용(스펙 2026-10-08 §5.3). variant 단위 깨우기는 그 variant 를
   * 기다리는 모든 주문을 깨워, 주문 단위로 횟수를 세는 리컨실러가 자기 대상 밖을 건드리게 된다.
   * 다른 경로가 먼저 깨웠으면 CAS 에 걸려 0 을 낸다.
   */
  async requeueAwaitingMatching(salesOrderId: string, tx?: DbTx): Promise<number> {
    if (!this.workflowGate.shouldRunFoCreation()) {
      return 0;
    }

    return this.dbService.run(async (trx) => {
      const updated = await trx
        .update(wmsTables.fulfillmentOrderCreationBacklogs)
        .set({
          status: 'pending',
          waitingVariantIds: [],
          failureReason: null,
          failureDetails: null,
          nextAttemptAt: new Date(),
          lockedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(wmsTables.fulfillmentOrderCreationBacklogs.salesOrderId, salesOrderId),
            eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'awaiting_matching'),
          ),
        )
        .returning({ id: wmsTables.fulfillmentOrderCreationBacklogs.id });
      return updated.length;
    }, tx);
  }

  private async updateTerminal(
    backlogId: string,
    status: 'completed' | 'not_required',
    fulfillmentOrderId: string | null,
    tx?: DbTx,
  ) {
    return this.dbService.run(
      (trx) =>
        trx
          .update(wmsTables.fulfillmentOrderCreationBacklogs)
          .set({
            status,
            fulfillmentOrderId,
            waitingVariantIds: [],
            failureReason: null,
            failureDetails: null,
            lockedAt: null,
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(wmsTables.fulfillmentOrderCreationBacklogs.id, backlogId),
              eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'processing'),
            ),
          )
          .returning(),
      tx,
    );
  }

  private calculateNextAttempt(attempts: number): Date {
    const delays = [10, 30, 60, 300, 900];
    const delaySeconds = delays[Math.min(Math.max(attempts - 1, 0), delays.length - 1)];
    return new Date(Date.now() + delaySeconds * 1000);
  }

  private isEnqueueContext(
    value: FulfillmentBacklogEnqueueContext | DbTx | undefined,
  ): value is FulfillmentBacklogEnqueueContext {
    return Boolean(value && typeof value === 'object' && 'isNewSalesOrder' in value);
  }

  private serializeError(error: unknown) {
    if (error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        stack: error.stack,
      };
    }

    return {
      name: 'Error',
      message: String(error),
    };
  }
}
