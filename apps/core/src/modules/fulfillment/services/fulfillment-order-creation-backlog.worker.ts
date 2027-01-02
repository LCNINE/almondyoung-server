import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import { desc, eq } from 'drizzle-orm';
import { WarehouseService } from '../../inventory/warehouse/services/warehouse.service';
import { DbTx, FulfillmentOrderCreationBacklog, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  FulfillmentCreationMissingLine,
  FulfillmentOrderCreationBacklogService,
} from '../backlog/fulfillment-order-creation-backlog.service';
import { FulfillmentsService } from './fulfillments.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { FulfillmentRefundState, WalletRefundClient } from '../../sales-order/services/wallet-refund.client';

@Injectable()
export class FulfillmentOrderCreationBacklogWorker {
  private readonly logger = new Logger(FulfillmentOrderCreationBacklogWorker.name);
  private isProcessing = false;

  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly backlog: FulfillmentOrderCreationBacklogService,
    private readonly fulfillments: FulfillmentsService,
    private readonly warehouses: WarehouseService,
    private readonly workflowGate: FulfillmentWorkflowGate,
    private readonly walletRefunds: WalletRefundClient,
  ) {}

  private get db() {
    return this.dbService.db;
  }

  // cron-overlap-safe: FOR UPDATE SKIP LOCKED 로 대기 행을 집고 status='processing' + locked_at 로 5분 lease 를 건다 (claimPending). 인스턴스가 겹쳐도 한 행은 한 번만 처리된다. 스케일아웃 대상 폴러라 주기당 한 번으로 묶지 않는다 (ADR-0036).
  @Cron(CronExpression.EVERY_10_SECONDS)
  async processPending() {
    if (!this.workflowGate.shouldRunFoCreation()) {
      return;
    }

    if (this.isProcessing) {
      this.logger.debug('Previous fulfillment creation backlog run is still active, skipping');
      return;
    }

    this.isProcessing = true;
    try {
      // 테넌트 DB 마다 그 맥락에서. 아래 본문이 실패를 삼키므로 한 DB 의 실패가 다른 DB 를 막지 않는다.
      await this.dbService.forEachDatabase(() => this.processPendingInCurrentDatabase());
    } finally {
      this.isProcessing = false;
    }
  }

  private async processPendingInCurrentDatabase() {
    try {
      const rows = await this.backlog.claimPending(20);
      for (const row of rows) {
        try {
          await this.processOne(row.id);
        } catch (error) {
          this.logger.error(`Failed to process fulfillment creation backlog ${row.id}`, error);
          try {
            await this.backlog.markFailed(row.id, row.attempts, error);
          } catch (markError) {
            this.logger.error(`Failed to mark fulfillment creation backlog ${row.id} as failed`, markError);
          }
        }
      }
    } catch (error) {
      this.logger.error('Failed to process fulfillment creation backlog batch', error);
    }
  }

  async processOne(backlogId: string) {
    if (!this.workflowGate.shouldRunFoCreation()) {
      return;
    }

    // 원격 Wallet 조회 중 tenant DB 트랜잭션을 붙잡지 않는다. 기존 FO/취소 행은 조회 자체를 생략한다.
    const preflight = await this.db.transaction(async (tx) => {
      const backlog = await this.backlog.findById(backlogId, tx);
      if (!backlog || backlog.status !== 'processing') return null;

      const [salesOrder] = await tx
        .select()
        .from(wmsTables.salesOrders)
        .where(eq(wmsTables.salesOrders.id, backlog.salesOrderId))
        .limit(1);
      if (!salesOrder || salesOrder.status === 'cancelled') return { intentId: null };

      const existing = await this.findExistingFulfillmentOrder(backlog.salesOrderId, tx);
      if (existing) return { intentId: null };

      return { intentId: salesOrder.salesChannel === 'medusa' ? salesOrder.walletIntentId : null };
    });
    if (!preflight) return;

    const refundState = preflight.intentId
      ? await this.walletRefunds.fulfillmentRefundState(preflight.intentId)
      : undefined;

    await this.db.transaction(async (tx) => {
      const backlog = await this.backlog.findById(backlogId, tx);
      if (!backlog || backlog.status !== 'processing') return;

      await this.processClaimed(backlog, tx, preflight.intentId, refundState);
    });
  }

  private async processClaimed(
    backlog: FulfillmentOrderCreationBacklog,
    tx: DbTx,
    checkedIntentId: string | null,
    refundState?: FulfillmentRefundState,
  ) {
    const [salesOrder] = await tx
      .select()
      .from(wmsTables.salesOrders)
      .where(eq(wmsTables.salesOrders.id, backlog.salesOrderId))
      .for('update')
      .limit(1);

    if (!salesOrder) {
      await this.backlog.markFailed(backlog.id, backlog.attempts, new Error('Sales order not found'), tx);
      return;
    }

    if (salesOrder.status === 'cancelled') {
      await this.backlog.markNotRequired(backlog.id, tx);
      return;
    }

    const existingFulfillmentOrder = await this.findExistingFulfillmentOrder(backlog.salesOrderId, tx);
    if (existingFulfillmentOrder) {
      await this.backlog.markCompleted(backlog.id, existingFulfillmentOrder.id, tx);
      return;
    }

    try {
      const requiresPhysicalFulfillmentOrder = await this.fulfillments.requiresPhysicalFulfillmentOrder(
        backlog.salesOrderId,
        tx,
      );
      if (!requiresPhysicalFulfillmentOrder) {
        await this.backlog.markNotRequired(backlog.id, tx);
        return;
      }

      if (salesOrder.salesChannel === 'medusa' && salesOrder.walletIntentId) {
        const currentRefundState = checkedIntentId === salesOrder.walletIntentId ? refundState : 'unknown';
        if (currentRefundState === 'fully_refunded') {
          await this.backlog.markNotRequiredForWalletRefund(backlog.id, tx);
          return;
        }
        if (await this.backlog.isWaitingForFullRefund(backlog.salesOrderId, tx)) {
          await this.backlog.markWalletPending(backlog.id, backlog.attempts, tx);
          return;
        }
        if (currentRefundState === 'unknown') {
          const previous = walletUnknownAttempts(backlog);
          await this.backlog.markWalletUnknown(backlog.id, previous + 1, tx);
          if (previous + 1 >= 5) {
            this.logger.warn(`Wallet refund review required for fulfillment creation backlog ${backlog.id}`);
          }
          return;
        }
        if (currentRefundState === 'pending_refund') {
          await this.backlog.markWalletPending(backlog.id, backlog.attempts, tx);
          return;
        }
      }

      // 같은 트랜잭션에서 읽는다 — 판매 창고 전환과 이 생성이 겹칠 때 서로 다른
      // 스냅샷을 보고 엇갈리지 않게 한다.
      const warehouseId = await this.warehouses.getDefaultId(tx);
      // savepoint 로 감싼다 — 이 워커는 create 의 실패를 잡아 같은 트랜잭션에서 markFailed 등을 쓰고 커밋한다.
      // 감싸지 않으면 create 가 실패 전에 쓴 것(라인 구성 굳히기 등)이 FO 없이 함께 커밋된다.
      const fulfillmentOrder = await tx.transaction((savepoint) =>
        this.fulfillments.create(
          {
            salesOrderId: backlog.salesOrderId,
            warehouseId,
            shippingAddress: salesOrder.shippingAddress as any,
          },
          savepoint,
        ),
      );

      if (fulfillmentOrder?.id) {
        await this.backlog.markCompleted(backlog.id, fulfillmentOrder.id, tx);
      } else {
        // V2 create performs the final locked routing check. A concurrently
        // resolved digital/void-only order intentionally returns no FO/Draft.
        await this.backlog.markNotRequired(backlog.id, tx);
      }
    } catch (error) {
      if (this.isCancelledSalesOrderError(error)) {
        await this.backlog.markNotRequired(backlog.id, tx);
        return;
      }

      const missingLines = this.extractMissingLines(error);
      if (missingLines.length > 0) {
        await this.backlog.markAwaitingMatching(backlog.id, missingLines, tx);
        return;
      }

      await this.backlog.markFailed(backlog.id, backlog.attempts, error, tx);
    }
  }

  private isCancelledSalesOrderError(error: unknown): boolean {
    if (!(error instanceof BadRequestException)) {
      return false;
    }

    const response = error.getResponse();
    if (typeof response === 'string') {
      return response.includes('Cannot create fulfillment for cancelled sales order');
    }

    if (!response || typeof response !== 'object') {
      return false;
    }

    const message = (response as { message?: unknown }).message;
    return typeof message === 'string' && message.includes('Cannot create fulfillment for cancelled sales order');
  }

  private async findExistingFulfillmentOrder(salesOrderId: string, tx: DbTx) {
    const [row] = await tx
      .select()
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId))
      .orderBy(desc(wmsTables.fulfillmentOrders.createdAt))
      .limit(1);

    return row;
  }

  private extractMissingLines(error: unknown): FulfillmentCreationMissingLine[] {
    if (!(error instanceof BadRequestException)) {
      return [];
    }

    const response = error.getResponse();
    if (!response || typeof response !== 'object') {
      return [];
    }

    const code = (response as { code?: unknown }).code;
    const missingLines = (response as { missingLines?: unknown }).missingLines;
    if (code !== 'PRODUCT_SKU_MATCHING_REQUIRED' || !Array.isArray(missingLines)) {
      return [];
    }

    return missingLines.filter(this.isMissingLine);
  }

  private isMissingLine(value: unknown): value is FulfillmentCreationMissingLine {
    if (!value || typeof value !== 'object') {
      return false;
    }

    const line = value as Partial<FulfillmentCreationMissingLine>;
    return (
      typeof line.salesOrderLineId === 'string' && typeof line.variantId === 'string' && typeof line.reason === 'string'
    );
  }
}

function walletUnknownAttempts(backlog: FulfillmentOrderCreationBacklog): number {
  if (backlog.failureReason !== 'WalletRefundStateUnknown') return 0;
  const details = backlog.failureDetails;
  if (typeof details !== 'object' || details === null) return 0;
  const value: unknown = Reflect.get(details, 'walletUnknownAttempts');
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
