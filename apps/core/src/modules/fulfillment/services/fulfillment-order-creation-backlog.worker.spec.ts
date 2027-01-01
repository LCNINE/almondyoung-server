import { singleDatabase } from '@app/db/testing/single-database';
import { BadRequestException } from '@nestjs/common';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { FulfillmentOrderCreationBacklogWorker } from './fulfillment-order-creation-backlog.worker';

describe('FulfillmentOrderCreationBacklogWorker', () => {
  const salesOrderId = '11111111-1111-1111-1111-111111111111';
  const backlogId = '22222222-2222-2222-2222-222222222222';
  const warehouseId = '33333333-3333-3333-3333-333333333333';

  function makeTx(options: { salesOrder?: Record<string, any>; fulfillmentOrder?: Record<string, any> } = {}) {
    const salesOrder = options.salesOrder ?? {
      id: salesOrderId,
      shippingAddress: { recipientName: 'R' },
    };

    const selectRowsFor = (table: unknown) => {
      if (table === wmsTables.salesOrders) return salesOrder ? [salesOrder] : [];
      if (table === wmsTables.fulfillmentOrders) {
        return options.fulfillmentOrder ? [options.fulfillmentOrder] : [];
      }
      return [];
    };

    const fakeTx: any = {
      // 워커가 create 를 savepoint 로 감싼다 — 가짜는 같은 tx 를 그대로 넘긴다
      transaction: (fn: (t: any) => any) => fn(fakeTx),
      select: jest.fn(() => ({
        from: (table: unknown) => ({
          where: () => {
            const rows = selectRowsFor(table);
            return {
              limit: () => rows,
              for: () => ({ limit: () => rows }),
              orderBy: () => ({
                limit: () => rows,
              }),
            };
          },
        }),
      })),
    };
    return fakeTx;
  }

  function makeWorker(
    options: {
      tx?: any;
      backlog?: Record<string, any>;
      fulfillmentOrder?: Record<string, any>;
      createError?: Error;
      requiresPhysicalFulfillmentOrder?: boolean;
      requiresPhysicalFulfillmentOrderError?: Error;
      shouldRunFoCreation?: boolean;
      createReturnsNull?: boolean;
      refundState?: 'not_fully_refunded' | 'pending_refund' | 'fully_refunded' | 'unknown';
    } = {},
  ) {
    const tx = options.tx ?? makeTx();
    const db = singleDatabase({
      db: {
        transaction: jest.fn((fn) => fn(tx)),
      },
    });
    const backlog = {
      claimPending: jest.fn(),
      findById: jest.fn().mockResolvedValue({
        id: backlogId,
        salesOrderId,
        status: 'processing',
        attempts: 1,
        ...(options.backlog ?? {}),
      }),
      markCompleted: jest.fn().mockResolvedValue(undefined),
      markNotRequired: jest.fn().mockResolvedValue(undefined),
      markNotRequiredForWalletRefund: jest.fn().mockResolvedValue(undefined),
      markAwaitingMatching: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
      markWalletUnknown: jest.fn().mockResolvedValue(undefined),
      markWalletPending: jest.fn().mockResolvedValue(undefined),
      isWaitingForFullRefund: jest.fn().mockResolvedValue(false),
    };
    const fulfillments = {
      requiresPhysicalFulfillmentOrder: jest.fn().mockImplementation(async () => {
        if (options.requiresPhysicalFulfillmentOrderError) throw options.requiresPhysicalFulfillmentOrderError;
        return options.requiresPhysicalFulfillmentOrder ?? true;
      }),
      create: jest.fn().mockImplementation(async () => {
        if (options.createError) throw options.createError;
        return options.createReturnsNull ? null : (options.fulfillmentOrder ?? { id: 'fo-1', status: 'ready' });
      }),
    };
    const warehouses = {
      getDefaultId: jest.fn(() => warehouseId),
    };
    const workflowGate = {
      shouldRunFoCreation: jest.fn(() => options.shouldRunFoCreation ?? true),
    };
    const walletRefunds = {
      fulfillmentRefundState: jest.fn().mockResolvedValue(options.refundState ?? 'not_fully_refunded'),
    };

    const worker = new FulfillmentOrderCreationBacklogWorker(
      db as any,
      backlog as any,
      fulfillments as any,
      warehouses as any,
      workflowGate as any,
      walletRefunds as any,
    );

    return { worker, tx, db, backlog, fulfillments, warehouses, workflowGate, walletRefunds };
  }

  it('creates a fulfillment order and completes the backlog', async () => {
    const { worker, backlog, fulfillments, warehouses } = makeWorker();

    await worker.processOne(backlogId);

    expect(fulfillments.create).toHaveBeenCalledWith(
      {
        salesOrderId,
        warehouseId,
        shippingAddress: { recipientName: 'R' },
      },
      expect.anything(),
    );
    expect(warehouses.getDefaultId).toHaveBeenCalledTimes(1);
    expect(backlog.markCompleted).toHaveBeenCalledWith(backlogId, 'fo-1', expect.anything());
  });

  it('marks void-only backlog as not_required without creating a zero-item fulfillment order', async () => {
    const { worker, backlog, fulfillments } = makeWorker({
      requiresPhysicalFulfillmentOrder: false,
    });

    await worker.processOne(backlogId);

    expect(fulfillments.requiresPhysicalFulfillmentOrder).toHaveBeenCalledWith(salesOrderId, expect.anything());
    expect(fulfillments.create).not.toHaveBeenCalled();
    expect(backlog.markNotRequired).toHaveBeenCalledWith(backlogId, expect.anything());
    expect(backlog.markCompleted).not.toHaveBeenCalled();
  });

  it('marks the backlog not_required when the final V2 locked routing check returns no FO', async () => {
    const { worker, backlog, fulfillments } = makeWorker({ createReturnsNull: true });

    await worker.processOne(backlogId);

    expect(fulfillments.create).toHaveBeenCalled();
    expect(backlog.markNotRequired).toHaveBeenCalledWith(backlogId, expect.anything());
    expect(backlog.markCompleted).not.toHaveBeenCalled();
  });

  it('leaves matching failures in awaiting_matching state', async () => {
    const missingLines = [
      {
        salesOrderLineId: 'line-1',
        variantId: 'variant-1',
        reason: 'NO_PRODUCT_SKU_MATCHING',
      },
    ];
    const { worker, backlog } = makeWorker({
      createError: new BadRequestException({
        code: 'PRODUCT_SKU_MATCHING_REQUIRED',
        missingLines,
      }),
    });

    await worker.processOne(backlogId);

    expect(backlog.markAwaitingMatching).toHaveBeenCalledWith(backlogId, missingLines, expect.anything());
    expect(backlog.markFailed).not.toHaveBeenCalled();
  });

  it('전액 환불을 기다리는 주문이면 Wallet 에 아직 환불이 없어도 출고주문을 만들지 않고 미룬다', async () => {
    const { worker, backlog, fulfillments } = makeWorker({
      refundState: 'not_fully_refunded',
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          salesChannel: 'medusa',
          walletIntentId: 'intent',
          shippingAddress: { recipientName: 'R' },
        },
      }),
    });
    backlog.isWaitingForFullRefund.mockResolvedValue(true);

    await worker.processOne(backlogId);

    expect(fulfillments.create).not.toHaveBeenCalled();
    expect(backlog.markWalletPending).toHaveBeenCalledWith(backlogId, 1, expect.anything());
  });

  it('does not create a duplicate fulfillment order when one already exists', async () => {
    const { worker, backlog, fulfillments, walletRefunds } = makeWorker({
      refundState: 'fully_refunded',
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          salesChannel: 'medusa',
          walletIntentId: 'intent',
          shippingAddress: { recipientName: 'R' },
        },
        fulfillmentOrder: { id: 'fo-existing', salesOrderId },
      }),
    });

    await worker.processOne(backlogId);

    expect(fulfillments.create).not.toHaveBeenCalled();
    expect(walletRefunds.fulfillmentRefundState).not.toHaveBeenCalled();
    expect(backlog.markCompleted).toHaveBeenCalledWith(backlogId, 'fo-existing', expect.anything());
  });

  it('marks cancelled sales-order backlog as not_required without retrying', async () => {
    const { worker, backlog, fulfillments } = makeWorker({
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          status: 'cancelled',
          shippingAddress: { recipientName: 'R' },
        },
      }),
    });

    await worker.processOne(backlogId);

    expect(fulfillments.create).not.toHaveBeenCalled();
    expect(backlog.markNotRequired).toHaveBeenCalledWith(backlogId, expect.anything());
    expect(backlog.markFailed).not.toHaveBeenCalled();
  });

  it.each(['pending_refund', 'unknown'] as const)(
    'holds Medusa FO creation when Wallet refund state is %s',
    async (refundState) => {
      const { worker, backlog, fulfillments, walletRefunds } = makeWorker({
        refundState,
        tx: makeTx({
          salesOrder: {
            id: salesOrderId,
            salesChannel: 'medusa',
            walletIntentId: 'intent',
            shippingAddress: { recipientName: 'R' },
          },
        }),
      });

      await worker.processOne(backlogId);

      expect(walletRefunds.fulfillmentRefundState).toHaveBeenCalledWith('intent');
      expect(fulfillments.create).not.toHaveBeenCalled();
      if (refundState === 'pending_refund') {
        expect(backlog.markWalletPending).toHaveBeenCalledWith(backlogId, 1, expect.anything());
      } else {
        expect(backlog.markWalletUnknown).toHaveBeenCalledWith(backlogId, 1, expect.anything());
      }
    },
  );

  it('ends a fully refunded backlog without creating a fulfillment order or moving money', async () => {
    const { worker, backlog, fulfillments } = makeWorker({
      refundState: 'fully_refunded',
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          salesChannel: 'medusa',
          walletIntentId: 'intent',
          shippingAddress: { recipientName: 'R' },
        },
      }),
    });

    await worker.processOne(backlogId);

    expect(fulfillments.create).not.toHaveBeenCalled();
    expect(backlog.markNotRequiredForWalletRefund).toHaveBeenCalledWith(backlogId, expect.anything());
    expect(backlog.markFailed).not.toHaveBeenCalled();
  });

  it('counts consecutive unknown Wallet reads and hands the fifth to review', async () => {
    const { worker, backlog, fulfillments } = makeWorker({
      refundState: 'unknown',
      backlog: {
        failureReason: 'WalletRefundStateUnknown',
        failureDetails: { walletUnknownAttempts: 4 },
      },
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          salesChannel: 'medusa',
          walletIntentId: 'intent',
          shippingAddress: { recipientName: 'R' },
        },
      }),
    });

    await worker.processOne(backlogId);

    expect(fulfillments.create).not.toHaveBeenCalled();
    expect(backlog.markWalletUnknown).toHaveBeenCalledWith(backlogId, 5, expect.anything());
  });

  // 교차 서비스 fence 계약이 구현되면 실패 기대가 뒤집혀 이 테스트가 빨개진다.
  it.failing('does not create a fulfillment order when Wallet refunds after the preflight read', async () => {
    const { worker, db, tx, fulfillments } = makeWorker({
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          salesChannel: 'medusa',
          walletIntentId: 'intent',
          shippingAddress: { recipientName: 'R' },
        },
      }),
    });
    let transactions = 0;
    let refundSucceeded = false;
    db.db.transaction.mockImplementation(async (fn: (value: typeof tx) => Promise<unknown>) => {
      transactions += 1;
      if (transactions === 2) refundSucceeded = true;
      return fn(tx);
    });
    fulfillments.create.mockImplementation(async () => {
      if (refundSucceeded) return { id: 'fo-after-refund' };
      return { id: 'fo-before-refund' };
    });

    await worker.processOne(backlogId);

    expect(fulfillments.create).not.toHaveBeenCalled();
  });

  it('allows a Medusa FO when only failed or partial refunds remain', async () => {
    const { worker, backlog, fulfillments } = makeWorker({
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          salesChannel: 'medusa',
          walletIntentId: 'intent',
          shippingAddress: { recipientName: 'R' },
        },
      }),
    });

    await worker.processOne(backlogId);

    expect(fulfillments.create).toHaveBeenCalledTimes(1);
    expect(backlog.markFailed).not.toHaveBeenCalled();
  });

  it('releases the tenant transaction before reading Wallet', async () => {
    const { worker, tx, db, walletRefunds } = makeWorker({
      tx: makeTx({
        salesOrder: {
          id: salesOrderId,
          salesChannel: 'medusa',
          walletIntentId: 'intent',
          shippingAddress: { recipientName: 'R' },
        },
      }),
    });
    const steps: string[] = [];
    db.db.transaction.mockImplementation(async (fn: (value: any) => Promise<unknown>) => {
      steps.push('begin');
      try {
        return await fn(tx);
      } finally {
        steps.push('end');
      }
    });
    walletRefunds.fulfillmentRefundState.mockImplementation(async () => {
      steps.push('wallet');
      return 'not_fully_refunded';
    });

    await worker.processOne(backlogId);

    expect(steps).toEqual(['begin', 'end', 'wallet', 'begin', 'end']);
  });

  it('marks a crashed claimed row failed and continues with the rest of the batch', async () => {
    const { worker, backlog, fulfillments } = makeWorker();
    const first = { id: backlogId, attempts: 2 };
    const second = { id: '44444444-4444-4444-4444-444444444444', attempts: 1 };
    const crash = new Error('select boom');

    backlog.claimPending.mockResolvedValue([first, second]);
    backlog.findById.mockImplementation(async (id: string) => {
      if (id === first.id) {
        throw crash;
      }

      return {
        id,
        salesOrderId,
        status: 'processing',
        attempts: 1,
      };
    });

    await worker.processPending();

    expect(backlog.markFailed).toHaveBeenCalledWith(first.id, first.attempts, crash);
    expect(fulfillments.create).toHaveBeenCalledTimes(1);
    expect(backlog.markCompleted).toHaveBeenCalledWith(second.id, 'fo-1', expect.anything());
  });

  it('does not claim or process backlog rows while fulfillment is in maintenance', async () => {
    const { worker, db, backlog, fulfillments } = makeWorker({ shouldRunFoCreation: false });

    await worker.processPending();
    await worker.processOne(backlogId);

    expect(backlog.claimPending).not.toHaveBeenCalled();
    expect(db.db.transaction).not.toHaveBeenCalled();
    expect(fulfillments.create).not.toHaveBeenCalled();
  });
});
