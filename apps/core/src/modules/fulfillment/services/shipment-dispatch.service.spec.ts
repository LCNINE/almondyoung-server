/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-misused-promises */
import { ForbiddenException } from '@nestjs/common';
import { getPermissionDecision, recordPermissionDecisions } from '@app/authorization';
import { FULFILLMENT_PERMISSION } from '../../../platform/auth/fulfillment-permissions';
import { ShipmentDispatchService } from './shipment-dispatch.service';
import { emitShipmentDispatched, enqueueCustomerShipmentNotices } from './dispatch-effects';
import { completeShipmentOperation, createShipmentOperation, loadShipmentAggregate } from './shipment-aggregate';

jest.mock('./shipment-aggregate', () => ({
  ...jest.requireActual('./shipment-aggregate'),
  loadShipmentAggregate: jest.fn(),
  createShipmentOperation: jest.fn(),
  completeShipmentOperation: jest.fn(),
}));

/** 라우트의 PermissionGuard 가 남기는 낙인 — 위조 불가라 실제 기록 함수로 만든다. */
function permissionDecision(permission: string) {
  const request = {};
  recordPermissionDecisions(request, [permission]);
  return getPermissionDecision(request, permission);
}

const FORCE_AUTHORIZATION = permissionDecision(FULFILLMENT_PERMISSION.DISPATCH_FORCE);
const STATION_FORCE_AUTHORIZATION = permissionDecision(FULFILLMENT_PERMISSION.DISPATCH_STATION_FORCE);

const IDS = {
  shipment: '00000000-0000-4000-8000-000000000001',
  line: '00000000-0000-4000-8000-000000000002',
  foi: '00000000-0000-4000-8000-000000000003',
  fo: '00000000-0000-4000-8000-000000000004',
  so: '00000000-0000-4000-8000-000000000005',
  sol: '00000000-0000-4000-8000-000000000006',
  sku: '00000000-0000-4000-8000-000000000007',
  warehouse: '00000000-0000-4000-8000-000000000008',
  source: '00000000-0000-4000-8000-000000000009',
  extraSource: '00000000-0000-4000-8000-000000000011',
  waybill: '00000000-0000-4000-8000-00000000000a',
  session: '00000000-0000-4000-8000-00000000000b',
  workItem: '00000000-0000-4000-8000-00000000000c',
  batch: '00000000-0000-4000-8000-00000000000d',
  actor: '00000000-0000-4000-8000-00000000000f',
  balance: '00000000-0000-4000-8000-000000000010',
};

class Query<T = any> implements PromiseLike<T[]> {
  constructor(private readonly rows: T[]) {}
  from(): this {
    return this;
  }
  innerJoin(): this {
    return this;
  }
  leftJoin(): this {
    return this;
  }
  where(): this {
    return this;
  }
  orderBy(): this {
    return this;
  }
  limit(): this {
    return this;
  }
  for(): this {
    return this;
  }
  then<TResult1 = T[], TResult2 = never>(
    onfulfilled?: ((value: T[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.rows).then(onfulfilled, onrejected);
  }
}

class Mutation implements PromiseLike<any[]> {
  values: Record<string, unknown> | Array<Record<string, unknown>> | null = null;
  setValue: Record<string, unknown> | null = null;
  constructor(private readonly returningRows: any[] = []) {}
  set(value: Record<string, unknown>): this {
    this.setValue = value;
    return this;
  }
  where(): this {
    return this;
  }
  returning(): this {
    return this;
  }
  onConflictDoNothing(): this {
    return this;
  }
  then<TResult1 = any[], TResult2 = never>(
    onfulfilled?: ((value: any[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.returningRows).then(onfulfilled, onrejected);
  }
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: IDS.line,
    shipmentId: IDS.shipment,
    fulfillmentOrderItemId: IDS.foi,
    skuId: IDS.sku,
    qty: 2,
    reservedQty: 2,
    inspectedQty: 1,
    lineVersion: 1,
    createdFromLineId: null,
    forced: false,
    createdAt: new Date(),
    ...overrides,
  };
}

function aggregate(overrides: Record<string, unknown> = {}) {
  return {
    shipment: {
      id: IDS.shipment,
      warehouseId: IDS.warehouse,
      status: 'planned',
      manifestVersion: 1,
      reservationVersion: 1,
      recipientSnapshot: { recipientName: 'Test' },
    },
    lines: [line()],
    waybill: {
      id: IDS.waybill,
      shipmentId: IDS.shipment,
      source: 'manual',
      status: 'registered',
      carrier: 'HANJIN',
      trackingNo: 'TRACK-1',
      manifestVersion: 1,
      recipientHash: 'a'.repeat(64),
    },
    session: { id: IDS.session, batchId: IDS.batch, status: 'active' },
    workItem: {
      id: IDS.workItem,
      batchId: IDS.batch,
      shipmentId: IDS.shipment,
      status: 'packing',
      packerId: IDS.actor,
      packerClaimedAt: new Date(),
      packerReleasedAt: null,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    },
    ...overrides,
  } as any;
}

function depsOf(service: ShipmentDispatchService) {
  const s = service as any;
  return {
    shipments: s.shipments,
    fulfillmentsV2: s.fulfillmentsV2,
    fulfillmentsV1: s.fulfillmentsV1,
    coreOrders: s.coreOrders,
  };
}

function makeService() {
  const tx = {
    update: jest.fn(() => new Mutation()),
    insert: jest.fn(() => {
      const mutation = new Mutation();
      return {
        ...mutation,
        values: (value: any) => {
          mutation.values = value;
          return mutation;
        },
      };
    }),
  } as any;
  const commands = {
    execute: jest.fn(async (_input: unknown, handler: any) => {
      const result = await handler(tx, 'command-1', 'hash');
      return result.response;
    }),
  };
  const inventory = { ship: jest.fn().mockResolvedValue({ eventId: 'stock-event-1' }) };
  const sessions = { moveCustody: jest.fn().mockResolvedValue({}), settleForDispatch: jest.fn().mockResolvedValue({}) };
  const shipmentReservations = {
    lockShipmentGraphForDispatch: jest.fn(),
    consumeForDispatch: jest.fn().mockResolvedValue({ affectedSkuIds: [IDS.sku] }),
    finalizeDispatchConsumption: jest.fn().mockResolvedValue(undefined),
  };
  const waybills = {
    assertDispatchable: jest.fn().mockResolvedValue(undefined),
    markUsed: jest.fn().mockResolvedValue(undefined),
  };
  const barcode = { parseBarcode: jest.fn() };
  // publisher 를 스트림별로 나눠 둔다 (ADR-0029 §5-1, Task 6-C-2). 회수 전에는 하나의 목에
  // 세 자리를 모두 넘기고 행의 `topic` 리터럴로 목적지를 확인했는데, 그 필드는 이제 스트림에서
  // 파생된다. **어느 publisher 가 불렸는가**로 확인하는 편이 더 강하다 — 빌더가 적은 문자열이
  // 아니라 실제 배선을 본다.
  const shipmentOutbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const fulfillmentV2Outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const fulfillmentV1Outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const coreOrderOutbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const audit = { logUserActionRequired: jest.fn().mockResolvedValue(undefined) };
  const workflowGate = { assertV2MutationAllowed: jest.fn() };
  const service = new ShipmentDispatchService(
    {} as any,
    commands as any,
    inventory as any,
    sessions as any,
    shipmentReservations as any,
    waybills as any,
    barcode as any,
    shipmentOutbox as any,
    fulfillmentV2Outbox as any,
    fulfillmentV1Outbox as any,
    audit as any,
    workflowGate as any,
    coreOrderOutbox as any,
    { assertCurrent: jest.fn(async () => undefined) } as never,
    { settle: jest.fn(() => Promise.resolve({ changed: [], releasedStrays: 0 })) } as never,
  );
  return {
    service,
    tx,
    commands,
    inventory,
    sessions,
    shipmentReservations,
    waybills,
    shipmentOutbox,
    fulfillmentV2Outbox,
    fulfillmentV1Outbox,
    coreOrderOutbox,
    audit,
  };
}

describe('ShipmentDispatchService', () => {
  beforeEach(() => {
    jest
      .mocked(loadShipmentAggregate)
      .mockResolvedValue({ shipment: aggregate().shipment, lines: [], fulfillmentOrderIds: [] } as any);
    jest.mocked(createShipmentOperation).mockResolvedValue({ id: 'operation-1' } as any);
    jest.mocked(completeShipmentOperation).mockResolvedValue(undefined);
  });

  it('dispatches on the last valid inspection scan in the same command transaction', async () => {
    const { service, tx, sessions } = makeService();
    const locked = aggregate();
    jest.spyOn(service as any, 'lockAggregate').mockResolvedValue(locked);
    jest.spyOn(service as any, 'resolveInspectionLine').mockResolvedValue(locked.lines[0]);
    jest.spyOn(service as any, 'moveInspectionCustody').mockResolvedValue(undefined);
    const dispatch = jest.spyOn(service as any, 'dispatchLocked').mockResolvedValue({
      shipmentId: IDS.shipment,
      status: 'shipped',
      dispatchAttemptId: 'attempt-1',
      attemptNo: 1,
    });

    const result = await service.inspectionScan(IDS.shipment, {
      barcode: `SKU-${IDS.sku}`,
      quantity: 1,
      actor: { id: IDS.actor, roles: ['logistics_worker'] },
      idempotencyKey: 'scan-last',
    });

    expect(result).toMatchObject({ status: 'shipped', inspectedQty: 2, dispatchAttemptId: 'attempt-1' });
    expect(dispatch).toHaveBeenCalledWith(locked, expect.objectContaining({ id: IDS.actor }), tx);
    expect(sessions.settleForDispatch).not.toHaveBeenCalled();
  });

  it('does not dispatch a partial inspection scan', async () => {
    const { service } = makeService();
    const locked = aggregate({ lines: [line({ qty: 3, inspectedQty: 0 })] });
    jest.spyOn(service as any, 'lockAggregate').mockResolvedValue(locked);
    jest.spyOn(service as any, 'resolveInspectionLine').mockResolvedValue(locked.lines[0]);
    jest.spyOn(service as any, 'moveInspectionCustody').mockResolvedValue(undefined);
    const dispatch = jest.spyOn(service as any, 'dispatchLocked');

    await expect(
      service.inspectionScan(IDS.shipment, {
        barcode: `SKU-${IDS.sku}`,
        quantity: 1,
        actor: { id: IDS.actor, roles: ['logistics_worker'] },
        idempotencyKey: 'scan-partial',
      }),
    ).resolves.toMatchObject({ status: 'inspecting', inspectedQty: 1, dispatchAttemptId: null });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('fills and durably flags forced inspection quantities before using the common dispatch path', async () => {
    const { service, tx } = makeService();
    const locked = aggregate({ lines: [line({ qty: 4, inspectedQty: 1 })] });
    jest.spyOn(service as any, 'lockAggregate').mockResolvedValue(locked);
    const moved = jest.spyOn(service as any, 'moveInspectionCustody').mockResolvedValue(undefined);
    const dispatch = jest.spyOn(service as any, 'dispatchLocked').mockResolvedValue({
      shipmentId: IDS.shipment,
      status: 'shipped',
      dispatchAttemptId: 'attempt-1',
      attemptNo: 1,
      forcedQuantities: [{ shipmentLineId: IDS.line, quantity: 3 }],
    });

    await service.forceDispatch(IDS.shipment, {
      reason: 'damaged scanner',
      csCaseId: 'case-1',
      note: 'approved by shift lead',
      actor: { id: IDS.actor, roles: ['logistics_manager'] },
      idempotencyKey: 'force-1',
      authorization: FORCE_AUTHORIZATION,
    });

    expect(moved).toHaveBeenCalledWith(IDS.session, locked.lines[0], 3, IDS.actor, 'force:force-1', tx);
    expect(locked.lines[0]).toMatchObject({ inspectedQty: 4, forced: true, lineVersion: 2 });
    expect(dispatch).toHaveBeenCalledWith(
      locked,
      expect.objectContaining({ id: IDS.actor }),
      tx,
      expect.objectContaining({ forcedQuantities: [{ shipmentLineId: IDS.line, quantity: 3 }] }),
    );
  });

  it('records a completed force_dispatch operation with the resolved reason and the command hash', async () => {
    const { service, tx } = makeService();
    jest
      .spyOn(service as any, 'lockAggregate')
      .mockResolvedValue(aggregate({ lines: [line({ qty: 4, inspectedQty: 1 })] }));
    jest.spyOn(service as any, 'moveInspectionCustody').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'dispatchLocked').mockResolvedValue({
      shipmentId: IDS.shipment,
      status: 'shipped',
      dispatchAttemptId: 'attempt-1',
      attemptNo: 1,
    });

    await service.forceDispatch(IDS.shipment, {
      reason: '무시되는 글',
      reasonCode: 'customer_urgent',
      requestChannel: 'phone',
      actor: { id: IDS.actor, roles: ['logistics_manager'] },
      idempotencyKey: 'force-op',
      authorization: FORCE_AUTHORIZATION,
    });

    expect(createShipmentOperation).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        type: 'force_dispatch',
        actorId: IDS.actor,
        reason: '고객이 급하게 보내 달라고 요청',
        reasonCode: 'customer_urgent',
        requestChannel: 'phone',
        idempotencyKey: 'force-op',
        requestHash: 'hash',
      }),
    );
    expect(completeShipmentOperation).toHaveBeenCalledWith(tx, 'operation-1', [
      expect.objectContaining({ shipmentId: IDS.shipment, role: 'target' }),
    ]);
  });

  it('rejects an unknown reason code or a missing request channel before claiming the command key', async () => {
    const { service, commands } = makeService();
    const base = {
      reason: 'x',
      actor: { id: IDS.actor, roles: ['logistics_manager'] },
      idempotencyKey: 'force-bad',
      authorization: FORCE_AUTHORIZATION,
    };
    await expect(service.forceDispatch(IDS.shipment, { ...base, reasonCode: 'nope' })).rejects.toThrow(
      'Unknown reason code',
    );
    await expect(service.forceDispatch(IDS.shipment, { ...base, reasonCode: 'customer_urgent' })).rejects.toThrow(
      'Request channel is required',
    );
    expect(commands.execute).not.toHaveBeenCalled();
  });

  it('keeps the command hash input unchanged without new fields and adds them only when present', async () => {
    const { service, commands } = makeService();
    jest
      .spyOn(service as any, 'lockAggregate')
      .mockResolvedValue(aggregate({ lines: [line({ qty: 4, inspectedQty: 1 })] }));
    jest.spyOn(service as any, 'moveInspectionCustody').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'dispatchLocked').mockResolvedValue({
      shipmentId: IDS.shipment,
      status: 'shipped',
      dispatchAttemptId: 'attempt-1',
      attemptNo: 1,
    });
    const base = {
      actor: { id: IDS.actor, roles: ['logistics_manager'] },
      idempotencyKey: 'force-hash',
      authorization: FORCE_AUTHORIZATION,
    };
    await service.forceDispatch(IDS.shipment, { ...base, reason: 'r' });
    await service.forceDispatch(IDS.shipment, { ...base, reason: 'r', reasonCode: 'scan_unavailable' });

    const [plain, coded] = commands.execute.mock.calls.map((call: any[]) => call[0].canonicalRequest);
    expect(Object.keys(plain).sort()).toEqual(['actorId', 'csCaseId', 'note', 'reason', 'shipmentId']);
    expect(coded).toMatchObject({ reasonCode: 'scan_unavailable' });
    expect('requestChannel' in coded).toBe(false);
  });

  it('rejects a direct force call without the permission decision even for a familiar raw role', async () => {
    const { service, commands } = makeService();
    await expect(
      service.forceDispatch(IDS.shipment, {
        reason: 'try bypass',
        actor: { id: IDS.actor, roles: ['logistics_manager'] },
        idempotencyKey: 'force-denied',
        authorization: undefined,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(commands.execute).not.toHaveBeenCalled();
  });

  it('rejects a decision for an unrelated permission', async () => {
    const { service, commands } = makeService();
    await expect(
      service.forceDispatch(IDS.shipment, {
        reason: 'wrong permission',
        actor: { id: IDS.actor, roles: ['logistics_worker'] },
        idempotencyKey: 'force-wrong-permission',
        authorization: permissionDecision(FULFILLMENT_PERMISSION.WAREHOUSE_OPERATE),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(commands.execute).not.toHaveBeenCalled();
  });

  it('rejects a look-alike decision the permission guard did not issue', async () => {
    const { service, commands } = makeService();
    await expect(
      service.forceDispatch(IDS.shipment, {
        reason: 'forged decision',
        actor: { id: IDS.actor, roles: ['logistics_manager'] },
        idempotencyKey: 'force-forged',
        authorization: Object.freeze({ permission: FULFILLMENT_PERMISSION.DISPATCH_FORCE, granted: true }),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(commands.execute).not.toHaveBeenCalled();
  });

  it('accepts the station force decision and runs the command', async () => {
    const { service, commands } = makeService();
    const locked = aggregate({ lines: [line({ qty: 4, inspectedQty: 1 })] });
    jest.spyOn(service as any, 'lockAggregate').mockResolvedValue(locked);
    jest.spyOn(service as any, 'moveInspectionCustody').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'dispatchLocked').mockResolvedValue({
      shipmentId: IDS.shipment,
      status: 'shipped',
      dispatchAttemptId: 'attempt-1',
      attemptNo: 1,
      forcedQuantities: [],
    });
    await service.forceDispatch(IDS.shipment, {
      reason: 'station_force_command',
      actor: { id: IDS.actor, roles: ['logistics_worker'] },
      idempotencyKey: 'force-station',
      authorization: STATION_FORCE_AUTHORIZATION,
    });
    expect(commands.execute).toHaveBeenCalledTimes(1);
  });

  it('emits internal shipment progress without fabricating an external order or v1 completion', async () => {
    const { service, shipmentOutbox, fulfillmentV2Outbox, fulfillmentV1Outbox } = makeService();
    const locked = aggregate();

    await emitShipmentDispatched(depsOf(service), { select: jest.fn(() => new Query([])) } as any, {
      origin: { warehouseId: locked.shipment.warehouseId },
      shipmentId: locked.shipment.id,
      attemptId: IDS.extraSource,
      attemptNo: 1,
      dispatchedAt: new Date('2026-07-15T00:00:00.000Z'),
      waybill: { id: locked.waybill.id, carrier: 'HANJIN', trackingNo: 'TRACK-1' },
      summaries: [
        {
          fulfillmentOrderId: IDS.fo,
          salesOrderId: null,
          shippedQty: 2,
          canceledQty: 0,
          outstandingQty: 0,
          fullyShipped: true,
          items: [{ id: IDS.foi, skuId: IDS.sku, shippedQty: 2 }],
        },
      ],
    });

    expect(shipmentOutbox.enqueue.mock.calls.map(([event]: any[]) => event.payload.orders)).toEqual([[]]);
    expect(fulfillmentV2Outbox.enqueue.mock.calls.map(([event]: any[]) => event.payload.orders)).toEqual([undefined]);
    // v1 완료 투영은 나가지 않는다 — 외부 주문을 지어내지 않는다는 것이 이 테스트의 주장이다.
    expect(fulfillmentV1Outbox.enqueue).not.toHaveBeenCalled();
  });

  it('emits ShipmentShipped with an EPOST waybill (K3 PR 5, N11)', async () => {
    const { service, shipmentOutbox } = makeService();
    const base = aggregate();
    const locked = { ...base, waybill: { ...base.waybill, carrier: 'EPOST' } };

    await emitShipmentDispatched(depsOf(service), { select: jest.fn(() => new Query([])) } as any, {
      origin: { warehouseId: locked.shipment.warehouseId },
      shipmentId: locked.shipment.id,
      attemptId: IDS.extraSource,
      attemptNo: 1,
      dispatchedAt: new Date('2026-07-15T00:00:00.000Z'),
      waybill: { id: locked.waybill.id, carrier: 'EPOST', trackingNo: 'TRACK-1' },
      summaries: [],
    });

    expect(shipmentOutbox.enqueue).toHaveBeenCalledTimes(1);
    expect(shipmentOutbox.enqueue.mock.calls[0][0].payload.invoice.carrier).toBe('EPOST');
  });

  it('redispatches a recalled shipment with attempt 2, a new waybill, exact stock sources and typed outbox', async () => {
    const {
      service,
      inventory,
      sessions,
      shipmentReservations,
      waybills,
      shipmentOutbox,
      fulfillmentV2Outbox,
      fulfillmentV1Outbox,
      audit,
    } = makeService();
    const locked = aggregate({ lines: [line({ qty: 2, inspectedQty: 2, forced: true, lineVersion: 2 })] });
    const recipientHash = locked.waybill.recipientHash;

    // 행 모양이 쿼리마다 달라 union 이 된다. 명시하지 않으면 Query<T> 가 첫 멤버로 T 를 고정한다.
    const queryRows: Record<string, unknown>[][] = [
      [{ shipmentLineId: IDS.line, sourceLocationId: IDS.source, qty: 2 }],
      [
        {
          id: IDS.balance,
          sessionId: IDS.session,
          skuId: IDS.sku,
          sourceLocationId: IDS.source,
          custodyType: 'PACKED',
          custodyRef: `work-item:${IDS.workItem}`,
          shipmentLineId: IDS.line,
          qty: 2,
        },
      ],
      [{ attemptNo: 1 }],
      [{ ...line({ qty: 2, inspectedQty: 2 }), shippedQty: 0, canceledQty: 0 }],
      [{ fulfillmentOrderId: IDS.fo }],
      [{ id: IDS.fo, salesOrderId: IDS.so }],
      [{ id: IDS.foi, fulfillmentOrderId: IDS.fo, skuId: IDS.sku, qty: 2, shippedQty: 2, canceledQty: 0 }],
      [
        {
          shipmentLineId: IDS.line,
          fulfillmentOrderItemId: IDS.foi,
          fulfillmentOrderId: IDS.fo,
          salesOrderId: IDS.so,
          salesOrderLineId: IDS.sol,
          salesChannel: 'medusa',
          channelOrderId: 'channel-order-1',
          channelOrderItemId: 'channel-item-1',
          channelProductId: 'channel-product-1',
          exchangeReturnLineId: null,
          extraSendReason: null,
          skuId: IDS.sku,
          qty: 2,
          fulfillmentOrderItemQty: 2,
          fulfillmentOrderItemShippedQty: 2,
          fulfillmentOrderItemCanceledQty: 0,
        },
      ],
    ];
    const tx = {
      select: jest.fn(() => new Query(queryRows.shift() ?? [])),
      execute: jest.fn().mockResolvedValue([]),
      insert: jest.fn(() => {
        const mutation = new Mutation();
        return {
          values: (value: any) => {
            mutation.values = value;
            return mutation;
          },
        };
      }),
      update: jest.fn(() => new Mutation([{ id: IDS.shipment }])), // 전이 함수가 .returning() 으로 한 행을 받아야 한다
    } as any;

    const result = await (service as any).dispatchLocked(locked, { id: IDS.actor, roles: ['logistics_worker'] }, tx, {
      forcedQuantities: [{ shipmentLineId: IDS.line, quantity: 1 }],
      reason: 'physical exception approved',
      csCaseId: 'CASE-1',
      note: 'shift lead present',
      commandRequestId: 'command-1',
      authorizationScope: FULFILLMENT_PERMISSION.DISPATCH_FORCE,
      beforeLineManifest: [
        {
          shipmentLineId: IDS.line,
          fulfillmentOrderItemId: IDS.foi,
          skuId: IDS.sku,
          qty: 2,
          inspectedQty: 1,
          forced: false,
          lineVersion: 1,
        },
      ],
    });

    expect(result).toMatchObject({ status: 'shipped', attemptNo: 2 });
    expect(inventory.ship).toHaveBeenCalledWith(
      expect.objectContaining({
        skuId: IDS.sku,
        locationId: IDS.source,
        quantity: 2,
        deferSellableProjection: true,
        batchSessionDispatch: { sessionId: IDS.session, dispatchAttemptSourceId: expect.any(String) },
      }),
      tx,
    );
    expect(sessions.settleForDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: IDS.session, quantity: 2, dispatchAttemptSourceId: expect.any(String) }),
      tx,
    );
    expect(shipmentReservations.consumeForDispatch).toHaveBeenCalledWith(
      IDS.shipment,
      expect.any(String),
      [{ shipmentLineId: IDS.line, quantity: 2 }],
      tx,
    );
    expect(shipmentReservations.finalizeDispatchConsumption).toHaveBeenCalledWith(IDS.shipment, [IDS.sku], tx);
    expect(shipmentOutbox.enqueue.mock.calls.map(([event]: any[]) => event.idempotencyKey)).toEqual([
      result.dispatchAttemptId,
    ]);
    expect(fulfillmentV2Outbox.enqueue.mock.calls.map(([event]: any[]) => event.idempotencyKey)).toEqual([
      `${result.dispatchAttemptId}:${IDS.fo}`,
    ]);
    expect(fulfillmentV1Outbox.enqueue.mock.calls.map(([event]: any[]) => event.idempotencyKey)).toEqual([
      `${IDS.fo}:fully-shipped`,
    ]);
    expect(audit.logUserActionRequired).toHaveBeenCalledWith(
      'shipment.dispatch.force',
      'fulfillment',
      `Force-dispatched shipment ${IDS.shipment}`,
      { userId: IDS.actor },
      expect.objectContaining({
        commandRequestId: 'command-1',
        authorization: {
          scope: FULFILLMENT_PERMISSION.DISPATCH_FORCE,
          granted: true,
          source: 'permission_guard',
        },
        shipmentId: IDS.shipment,
        fulfillmentOrderIds: [IDS.fo],
        waybill: expect.objectContaining({
          waybillId: IDS.waybill,
          manifestVersion: 1,
          recipientHash,
        }),
        beforeLineManifest: [expect.objectContaining({ shipmentLineId: IDS.line, inspectedQty: 1, forced: false })],
        afterLineManifest: [expect.objectContaining({ shipmentLineId: IDS.line, inspectedQty: 2, forced: true })],
        lineage: expect.objectContaining({
          sessionId: IDS.session,
          workItemId: IDS.workItem,
          dispatchAttemptId: result.dispatchAttemptId,
          stockJournalId: expect.any(String),
          dispatchAttemptSourceIds: [expect.any(String)],
          stockEventIds: ['stock-event-1'],
          sources: [
            expect.objectContaining({
              dispatchAttemptSourceId: expect.any(String),
              shipmentLineId: IDS.line,
              sourceLocationId: IDS.source,
              stockEventId: 'stock-event-1',
            }),
          ],
        }),
        stateTransitions: expect.arrayContaining([
          { resource: 'shipment', id: IDS.shipment, from: 'planned', to: 'shipped' },
          { resource: 'waybill', id: IDS.waybill, from: 'registered', to: 'used' },
          { resource: 'work_item', id: IDS.workItem, from: 'packing', to: 'completed' },
          expect.objectContaining({ resource: 'dispatch_attempt', id: result.dispatchAttemptId, to: 'dispatched' }),
        ]),
      }),
      tx,
    );
    // seam 순서: assertDispatchable 가 markUsed 보다 먼저 호출된다(둘 다 같은 tx).
    expect(waybills.assertDispatchable).toHaveBeenCalledWith(IDS.shipment, tx);
    expect(waybills.markUsed).toHaveBeenCalledWith(IDS.shipment, tx);
    expect(waybills.assertDispatchable.mock.invocationCallOrder[0]).toBeLessThan(
      waybills.markUsed.mock.invocationCallOrder[0],
    );
  });

  it.each([
    {
      caseName: 'an extra location',
      extraBalance: {
        id: '00000000-0000-4000-8000-000000000012',
        sessionId: IDS.session,
        skuId: IDS.sku,
        sourceLocationId: IDS.extraSource,
        custodyType: 'PACKED',
        custodyRef: `work-item:${IDS.workItem}`,
        shipmentLineId: IDS.line,
        qty: 1,
      },
    },
    {
      caseName: 'a non-PACKED custody type',
      extraBalance: {
        id: '00000000-0000-4000-8000-000000000013',
        sessionId: IDS.session,
        skuId: IDS.sku,
        sourceLocationId: IDS.source,
        custodyType: 'TOTE',
        custodyRef: 'tote:unexpected',
        shipmentLineId: IDS.line,
        qty: 1,
      },
    },
  ])('rejects target-line custody with $caseName before creating a dispatch attempt', async ({ extraBalance }) => {
    const { service, inventory } = makeService();
    const locked = aggregate({ lines: [line({ qty: 2, inspectedQty: 2 })] });
    // 행 모양이 쿼리마다 달라 union 이 된다. 명시하지 않으면 Query<T> 가 첫 멤버로 T 를 고정한다.
    const queryRows: Record<string, unknown>[][] = [
      [{ shipmentLineId: IDS.line, sourceLocationId: IDS.source, qty: 2 }],
      [
        {
          id: IDS.balance,
          sessionId: IDS.session,
          skuId: IDS.sku,
          sourceLocationId: IDS.source,
          custodyType: 'PACKED',
          custodyRef: `work-item:${IDS.workItem}`,
          shipmentLineId: IDS.line,
          qty: 2,
        },
        extraBalance,
      ],
    ];
    const tx = {
      select: jest.fn(() => new Query(queryRows.shift() ?? [])),
      execute: jest.fn().mockResolvedValue([]),
      insert: jest.fn(() => new Mutation()),
      update: jest.fn(() => new Mutation()),
    } as any;

    await expect(
      (service as any).dispatchLocked(locked, { id: IDS.actor, roles: ['logistics_worker'] }, tx),
    ).rejects.toMatchObject({ response: { code: 'SHIPMENT_DISPATCH_CUSTODY_MISMATCH' } });
    expect(inventory.ship).not.toHaveBeenCalled();
    expect(tx.insert).not.toHaveBeenCalled();
  });

  it('fails on a stale waybill before any economic effect', async () => {
    const { service, inventory, shipmentReservations, waybills } = makeService();
    waybills.assertDispatchable.mockRejectedValue(new Error('WAYBILL_STALE: waybill does not match shipment'));
    await expect(
      (service as any).dispatchLocked(
        aggregate({ lines: [line({ qty: 2, inspectedQty: 2 })] }),
        { id: IDS.actor, roles: ['logistics_worker'] },
        {},
      ),
    ).rejects.toThrow(/WAYBILL_STALE/);
    expect(inventory.ship).not.toHaveBeenCalled();
    expect(shipmentReservations.consumeForDispatch).not.toHaveBeenCalled();
  });

  describe('고객 발송 알림 이벤트', () => {
    const order = (overrides: Record<string, unknown> = {}) => ({
      salesOrderId: IDS.so,
      fulfillmentOrderId: IDS.fo,
      salesChannel: 'medusa',
      channelOrderId: 'order_01',
      isPartial: true,
      lines: [],
      ...overrides,
    });
    const notify = (service: ShipmentDispatchService, orders: unknown[], customers: unknown[]) =>
      enqueueCustomerShipmentNotices(
        depsOf(service).coreOrders,
        { select: jest.fn(() => new Query(customers)) } as any,
        orders as any,
        'attempt-1',
        'HANJIN',
        'TRACK-1',
        new Date('2026-09-22T01:00:00.000Z'),
      );

    it('자사몰 회원 주문이면 받는 사람과 부분 발송 여부를 담아 싣는다', async () => {
      const { service, coreOrderOutbox } = makeService();

      await notify(
        service,
        [order()],
        [
          {
            id: IDS.so,
            displayOrderNo: '3900',
            customerId: 'user-1',
            customerEmail: 'a@example.com',
            customerName: '홍길동',
          },
        ],
      );

      expect(coreOrderOutbox.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: `so-shipment-dispatched:attempt-1:${IDS.so}`,
          eventType: 'SalesOrderShipmentDispatched',
          payload: expect.objectContaining({
            displayOrderNo: '3900',
            customerEmail: 'a@example.com',
            isPartial: true,
            carrier: 'HANJIN',
            trackingNo: 'TRACK-1',
          }),
        }),
        expect.anything(),
      );
    });

    it('외부 채널 주문이나 이메일 없는 주문은 싣지 않는다', async () => {
      const { service, coreOrderOutbox } = makeService();

      await notify(service, [order({ salesChannel: 'naver' })], []);
      await notify(service, [order()], [{ id: IDS.so, customerId: 'user-1', customerEmail: null }]);

      expect(coreOrderOutbox.enqueue).not.toHaveBeenCalled();
    });
  });
});
