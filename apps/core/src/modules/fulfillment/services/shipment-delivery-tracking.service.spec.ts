/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { ArgumentsHost, ConflictException } from '@nestjs/common';
import { GlobalExceptionFilter } from '@app/shared';
import { wmsTables } from '../../inventory/schema/inventory.schema';
import { ShipmentDeliveryTrackingService } from './shipment-delivery-tracking.service';

const attemptId = '22222222-2222-4222-8222-222222222222';
const shipmentId = '11111111-1111-4111-8111-111111111111';
const fulfillmentOrderId = '66666666-6666-4666-8666-666666666666';
const salesOrderId = '55555555-5555-4555-8555-555555555555';
const occurredAt = '2026-07-15T04:05:06.000Z';

type UpdateCapture = { table: unknown; values?: unknown };

function makeHarness(selectResults: unknown[][], insertResults: unknown[][] = [[]]) {
  const queuedSelects = [...selectResults];
  const queuedInserts = [...insertResults];
  const updates: UpdateCapture[] = [];
  const insertedValues: Array<{ table: unknown; values: unknown }> = [];

  const query = (rows: unknown[]) => {
    const builder: any = {
      from: jest.fn(() => builder),
      innerJoin: jest.fn(() => builder),
      leftJoin: jest.fn(() => builder),
      where: jest.fn(() => builder),
      orderBy: jest.fn(() => builder),
      limit: jest.fn(() => builder),
      for: jest.fn(() => builder),
      then: (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(rows).then(resolve, reject),
    };
    return builder;
  };
  const tx: any = {
    execute: jest.fn().mockResolvedValue(undefined),
    select: jest.fn(() => query(queuedSelects.shift() ?? [])),
    selectDistinct: jest.fn(() => query(queuedSelects.shift() ?? [])),
    insert: jest.fn((table: unknown) => {
      const capture = { table, values: undefined as unknown };
      insertedValues.push(capture);
      const builder: any = {
        values: jest.fn((values: unknown) => {
          capture.values = values;
          return builder;
        }),
        onConflictDoNothing: jest.fn(() => builder),
        returning: jest.fn(() => Promise.resolve(queuedInserts.shift() ?? [])),
      };
      return builder;
    }),
    update: jest.fn((table: unknown) => {
      const capture: UpdateCapture = { table };
      updates.push(capture);
      const builder: any = {
        set: jest.fn((values: unknown) => {
          capture.values = values;
          return builder;
        }),
        // 전이 함수는 .where(...).returning() 으로 끝난다. 직접 await 하는 쪽도 그대로 동작해야 한다.
        where: jest.fn(() => Object.assign(Promise.resolve(undefined), { returning: () => Promise.resolve([]) })),
      };
      return builder;
    }),
  };
  const db = { run: jest.fn((fn: (trx: unknown) => unknown) => fn(tx)) };
  const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const workflowGate = { assertV2MutationAllowed: jest.fn() };
  const shipmentReservations = { lockShipmentGraphForDispatch: jest.fn().mockResolvedValue(undefined) };
  const service = new ShipmentDeliveryTrackingService(
    db as never,
    outbox as never,
    outbox as never,
    workflowGate as never,
    shipmentReservations as never,
  );
  return { service, tx, outbox, workflowGate, shipmentReservations, updates, insertedValues };
}

const attempt = {
  id: attemptId,
  shipmentId,
  attemptNo: 2,
  status: 'dispatched',
  kind: 'warehouse',
  idempotencyKey: 'dispatch-command-2',
  invoiceId: '44444444-4444-4444-8444-444444444444',
  stockJournalId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  reversalJournalId: null,
  dispatchedAt: new Date('2026-07-14T04:05:06.000Z'),
  carrierAcceptedAt: null,
  recalledAt: null,
  recoveryCode: null,
  createdAt: new Date('2026-07-14T04:05:06.000Z'),
  updatedAt: new Date('2026-07-14T04:05:06.000Z'),
};

describe('ShipmentDeliveryTrackingService', () => {
  it('공급처 발송 시도에는 배송완료 추적을 기록하지 않고 상자 상태를 그대로 둔다', async () => {
    const { service, tx, shipmentReservations, updates, insertedValues } = makeHarness([
      [],
      [{ shipmentId, kind: 'supplier' }],
    ]);

    const error = await service
      .recordProviderEvent(attemptId, {
        providerEventId: 'supplier-delivered',
        status: 'delivered',
        occurredAt,
      })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      status: 409,
      response: {
        code: 'SUPPLIER_TRACKING_UNSUPPORTED',
        message: '공급처 발송 상자는 배송 추적을 기록할 수 없습니다.',
      },
    });

    let response: unknown;
    const reply = {
      status: () => reply,
      send: (body: unknown) => {
        response = body;
      },
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => reply,
        getRequest: () => ({ method: 'POST', url: '/tracking-events' }),
      }),
    } as ArgumentsHost;
    new GlobalExceptionFilter().catch(error, host);
    expect(response).toMatchObject({
      code: 'SUPPLIER_TRACKING_UNSUPPORTED',
      message: '공급처 발송 상자는 배송 추적을 기록할 수 없습니다.',
    });

    expect(tx.execute).not.toHaveBeenCalled();
    expect(shipmentReservations.lockShipmentGraphForDispatch).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
    expect(insertedValues).toHaveLength(0);
  });
  it('records delivery for the referenced attempt, emits attempt event, and never mutates FO state', async () => {
    const { service, tx, outbox, workflowGate, shipmentReservations, updates, insertedValues } = makeHarness(
      [
        [],
        [{ shipmentId }],
        [attempt],
        [{ status: 'shipped' }],
        [{ id: attemptId }],
        [{ salesOrderId }],
        [{ fulfillmentOrderId }],
        [{ id: 'full-shipped-outbox' }],
        [
          { id: attemptId, status: 'dispatched' },
          { id: '33333333-3333-4333-8333-333333333333', status: 'dispatched' },
        ],
        [], // 이 창고 FO 에는 공급처 시도가 없다
        [
          { dispatchAttemptId: attemptId, timestamp: new Date(occurredAt) },
          {
            dispatchAttemptId: '33333333-3333-4333-8333-333333333333',
            timestamp: new Date('2026-07-15T05:05:06.000Z'),
          },
        ],
        [{ salesOrderId, channelOrderId: 'NAVER-ORDER-1' }],
      ],
      [[{ id: 'tracking-1' }]],
    );

    await expect(
      service.recordProviderEvent(attemptId, {
        providerEventId: 'provider-delivered-1',
        status: 'delivered',
        occurredAt,
        location: 'Seoul',
      }),
    ).resolves.toEqual({
      shipmentId,
      dispatchAttemptId: attemptId,
      providerEventId: 'provider-delivered-1',
      status: 'delivered',
      replayed: false,
    });

    expect(insertedValues).toContainEqual({
      table: wmsTables.shipmentTracking,
      values: expect.objectContaining({ dispatchAttemptId: attemptId, shipmentId, status: 'delivered' }),
    });
    expect(updates).toEqual([
      {
        table: wmsTables.dispatchAttempts,
        values: expect.objectContaining({ carrierAcceptedAt: new Date(occurredAt) }),
      },
      {
        table: wmsTables.shipments,
        values: expect.objectContaining({ status: 'delivered', deliveredAt: new Date(occurredAt) }),
      },
      { table: wmsTables.shipments, values: { entrancePassword: null } },
      { table: wmsTables.salesOrders, values: { entrancePassword: null, entrancePasswordExpiresAt: null } },
    ]);
    expect(updates.some((update) => update.table === wmsTables.fulfillmentOrders)).toBe(false);
    expect(outbox.enqueue).toHaveBeenCalledTimes(2);
    expect(outbox.enqueue).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ eventType: 'ShipmentDelivered', idempotencyKey: attemptId }),
      expect.anything(),
    );
    expect(tx.execute).toHaveBeenCalledTimes(2);
    expect(shipmentReservations.lockShipmentGraphForDispatch).toHaveBeenCalledWith(shipmentId, tx);
    expect(workflowGate.assertV2MutationAllowed).toHaveBeenCalledWith('shipment.tracking.record');
    expect(outbox.enqueue).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        eventType: 'FulfillmentDelivered',
        idempotencyKey: `${fulfillmentOrderId}:fully-delivered`,
        payload: expect.objectContaining({ deliveredAt: '2026-07-15T05:05:06.000Z' }),
      }),
      expect.anything(),
    );
  });

  it('does not emit V1 delivery until full-shipped projection and every non-recalled attempt are delivered', async () => {
    const otherAttemptId = '33333333-3333-4333-8333-333333333333';
    const { service, outbox } = makeHarness(
      [
        [],
        [{ shipmentId }],
        [attempt],
        [{ status: 'shipped' }],
        [{ id: attemptId }],
        [{ salesOrderId }],
        [{ fulfillmentOrderId }],
        [{ id: 'full-shipped-outbox' }],
        [
          { id: attemptId, status: 'dispatched' },
          { id: otherAttemptId, status: 'dispatched' },
        ],
        [{ dispatchAttemptId: attemptId, timestamp: new Date(occurredAt) }],
      ],
      [[{ id: 'tracking-1' }]],
    );

    await service.recordProviderEvent(attemptId, {
      providerEventId: 'provider-delivered-partial',
      status: 'delivered',
      occurredAt,
    });

    expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    expect(outbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ShipmentDelivered' }),
      expect.anything(),
    );
  });

  it('treats only an exact provider event replay as a no-op', async () => {
    const existing = {
      id: 'tracking-1',
      shipmentId,
      dispatchAttemptId: attemptId,
      providerEventId: 'provider-delivered-1',
      status: 'delivered',
      location: 'Seoul',
      timestamp: new Date(occurredAt),
    };
    const exact = makeHarness([[existing]]);
    await expect(
      exact.service.recordProviderEvent(attemptId, {
        providerEventId: 'provider-delivered-1',
        status: 'delivered',
        occurredAt,
        location: 'Seoul',
      }),
    ).resolves.toEqual(expect.objectContaining({ replayed: true }));
    expect(exact.outbox.enqueue).not.toHaveBeenCalled();
    expect(exact.updates).toHaveLength(0);

    const conflicting = makeHarness([[existing]]);
    await expect(
      conflicting.service.recordProviderEvent(attemptId, {
        providerEventId: 'provider-delivered-1',
        status: 'in_transit',
        occurredAt,
        location: 'Seoul',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('fails closed for recalled attempts so a late old webhook cannot complete a redispatched shipment', async () => {
    const { service, outbox, updates, insertedValues } = makeHarness([
      [],
      [{ shipmentId }],
      [{ ...attempt, status: 'recalled', recalledAt: new Date('2026-07-15T03:00:00.000Z') }],
    ]);

    await expect(
      service.recordProviderEvent(attemptId, {
        providerEventId: 'late-old-attempt',
        status: 'delivered',
        occurredAt,
      }),
    ).rejects.toThrow(ConflictException);
    expect(insertedValues).toHaveLength(0);
    expect(updates).toHaveLength(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('records late carrier evidence during recall quarantine without projecting delivery', async () => {
    const operationId = '77777777-7777-4777-8777-777777777777';
    const recallPendingAttempt = {
      ...attempt,
      status: 'recovery_required',
      recoveryCode: 'DISPATCH_RECALL_PENDING',
    };
    const operation = {
      id: operationId,
      type: 'recall',
      status: 'pending',
      beforeManifestSnapshot: { intent: { dispatchAttemptId: attemptId } },
    };
    const { service, outbox, updates, insertedValues, shipmentReservations } = makeHarness(
      [
        [],
        [recallPendingAttempt],
        [operation],
        [operation],
        [{ operationId }],
        [recallPendingAttempt],
        [{ status: 'recovery_required', recoveryCode: 'DISPATCH_RECALL_PENDING' }],
        [{ id: attemptId }],
      ],
      [[{ id: 'tracking-recall-pending' }]],
    );

    await expect(
      service.recordProviderEvent(attemptId, {
        providerEventId: 'late-recall-carrier-progress',
        status: 'in_transit',
        occurredAt,
      }),
    ).resolves.toEqual({
      shipmentId,
      dispatchAttemptId: attemptId,
      providerEventId: 'late-recall-carrier-progress',
      status: 'in_transit',
      replayed: false,
    });

    expect(insertedValues).toContainEqual({
      table: wmsTables.shipmentTracking,
      values: expect.objectContaining({ dispatchAttemptId: attemptId, status: 'in_transit' }),
    });
    expect(updates).toEqual([
      {
        table: wmsTables.dispatchAttempts,
        values: expect.objectContaining({ carrierAcceptedAt: new Date(occurredAt) }),
      },
      {
        table: wmsTables.shipmentOperations,
        values: expect.objectContaining({ status: 'recovery_required' }),
      },
    ]);
    expect(updates.some((update) => update.table === wmsTables.shipments)).toBe(false);
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(shipmentReservations.lockShipmentGraphForDispatch).toHaveBeenCalledWith(shipmentId, expect.anything());
  });

  it('rejects carrier evidence whose occurrence time predates dispatch', async () => {
    const { service, outbox, updates } = makeHarness([[], [{ shipmentId }], [attempt]]);

    await expect(
      service.recordProviderEvent(attemptId, {
        providerEventId: 'provider-before-dispatch',
        status: 'in_transit',
        occurredAt: '2026-07-13T04:05:06.000Z',
      }),
    ).rejects.toThrow(ConflictException);
    expect(updates).toHaveLength(0);
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('rejects blank provider identity and invalid occurrence time before opening a transaction', async () => {
    const blank = makeHarness([]);
    await expect(
      blank.service.recordProviderEvent(attemptId, {
        providerEventId: '   ',
        status: 'in_transit',
        occurredAt,
      }),
    ).rejects.toThrow('providerEventId');
    expect(blank.tx.select).not.toHaveBeenCalled();

    const invalidTime = makeHarness([]);
    await expect(
      invalidTime.service.recordProviderEvent(attemptId, {
        providerEventId: 'provider-invalid-time',
        status: 'in_transit',
        occurredAt: 'not-a-date',
      }),
    ).rejects.toThrow('occurredAt');
    expect(invalidTime.tx.select).not.toHaveBeenCalled();
  });

  it('moves carrierAcceptedAt backward when an earlier out-of-order carrier event arrives', async () => {
    const laterAcceptance = new Date('2026-07-15T05:00:00.000Z');
    const earlierEvidence = '2026-07-15T03:00:00.000Z';
    const { service, updates } = makeHarness(
      [
        [],
        [{ shipmentId }],
        [{ ...attempt, carrierAcceptedAt: laterAcceptance }],
        [{ status: 'in_transit' }],
        [{ id: attemptId }],
      ],
      [[{ id: 'tracking-earlier' }]],
    );

    await service.recordProviderEvent(attemptId, {
      providerEventId: 'provider-earlier-evidence',
      status: 'in_transit',
      occurredAt: earlierEvidence,
    });

    expect(updates[0]).toEqual({
      table: wmsTables.dispatchAttempts,
      values: expect.objectContaining({ carrierAcceptedAt: new Date(earlierEvidence) }),
    });
  });

  /**
   * 공동현관 비번은 배송이 끝나면 존재 이유가 사라지는 크리덴셜이다 — 쇼핑몰이 고객에게
   * "배송 완료 후 삭제됩니다" 라고 약속했고 개인정보처리방침이 "지체 없이 파기" 를 적었다.
   * core 가 SoT 이므로 파기도 여기서 일어나야 한다.
   */
  describe('공동현관 비번 파기', () => {
    it('이미 delivered 인 상자에 늦은 배송완료 증거가 또 와도 파기를 다시 시도한다(멱등)', async () => {
      const { service, updates } = makeHarness(
        [
          [],
          [{ shipmentId }],
          [attempt],
          // 상태 전이 UPDATE 는 'shipped'|'in_transit' 만 매치하므로 여기서 0행이다.
          // 파기가 그 UPDATE 에 얹혀 있으면 이 경로에서 조용히 건너뛰어진다.
          [{ status: 'delivered' }],
          [{ id: attemptId }],
          [{ salesOrderId }],
          [],
        ],
        [[{ id: 'tracking-late-delivered' }]],
      );

      await service.recordProviderEvent(attemptId, {
        providerEventId: 'provider-delivered-again',
        status: 'delivered',
        occurredAt,
      });

      expect(updates).toContainEqual({ table: wmsTables.shipments, values: { entrancePassword: null } });
      expect(updates).toContainEqual({
        table: wmsTables.salesOrders,
        values: { entrancePassword: null, entrancePasswordExpiresAt: null },
      });
    });

    it('상자를 이행하는 주문이 없으면 sales_orders 를 건드리지 않는다', async () => {
      const { service, updates } = makeHarness(
        [[], [{ shipmentId }], [attempt], [{ status: 'shipped' }], [{ id: attemptId }], [], []],
        [[{ id: 'tracking-orphan' }]],
      );

      await service.recordProviderEvent(attemptId, {
        providerEventId: 'provider-delivered-orphan',
        status: 'delivered',
        occurredAt,
      });

      expect(updates).toContainEqual({ table: wmsTables.shipments, values: { entrancePassword: null } });
      expect(updates.some((update) => update.table === wmsTables.salesOrders)).toBe(false);
    });

    /**
     * 두 전이를 **한 테스트 안에서** 비교한다. 나눠 두면 `in_transit` 쪽은 파기 코드를
     * 통째로 지워도 통과하는 공허한 가드가 된다 — 실패할 수 없는 테스트는 커버리지처럼
     * 읽히므로 없느니만 못하다. 양쪽을 같이 걸면 파기를 지웠을 때도(delivered 쪽),
     * 전이 판정을 잘못 붙였을 때도(in_transit 쪽) 빨개진다.
     */
    it('delivered 에서만 파기한다 — in_transit 은 아직 배송 중이라 비번이 필요하다', async () => {
      const purgedTables = async (status: 'in_transit' | 'delivered') => {
        const { service, updates } = makeHarness(
          [[], [{ shipmentId }], [attempt], [{ status: 'shipped' }], [{ id: attemptId }], [{ salesOrderId }], []],
          [[{ id: `tracking-${status}` }]],
        );
        await service.recordProviderEvent(attemptId, {
          providerEventId: `provider-${status}`,
          status,
          occurredAt,
        });
        return updates
          .filter((update) => Object.prototype.hasOwnProperty.call(update.values, 'entrancePassword'))
          .map((update) => update.table);
      };

      expect(await purgedTables('delivered')).toEqual([wmsTables.shipments, wmsTables.salesOrders]);
      expect(await purgedTables('in_transit')).toEqual([]);
    });
  });
});
