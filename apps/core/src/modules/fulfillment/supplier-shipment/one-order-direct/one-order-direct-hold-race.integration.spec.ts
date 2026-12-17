import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { and, eq } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as postgres from 'postgres';
import {
  CORE_ORDER_STREAM,
  FULFILLMENT_STREAM,
  FULFILLMENT_V2_STREAM,
  SHIPMENT_STREAM,
} from '@packages/event-contracts/streams';
import { DbTx, wmsSchema, wmsTables } from '../../../inventory/schema/inventory.schema';
import { AuditService } from '../../../inventory/shared/services/audit.service';
import { outboxPublisherFor } from '../../outbox/__support__/outbox-publisher.factory';
import { makeDb, makeDbService, wireLogistics, Wired } from '../../services/__support__';
import { FulfillmentCommandService } from '../../services/fulfillment-command.service';
import { FulfillmentInvariantService } from '../../services/fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from '../../services/fulfillment-workflow-gate.service';
import { WaybillRepository } from '../../waybill/waybill.repository';
import { addOrder, seedWorld } from '../../stock-allocation/__support__/allocation-world';
import { ShipHoldManager } from '../../stock-hold/ship-hold.manager';
import { seedDirectSupplier } from '../../order-progress/__support__/order-progress.fixtures';
import { DirectDeliveryNotEligibleError } from './one-order-direct.errors';
import { OneOrderDirectManager } from './one-order-direct.manager';

const DATABASE_URL = process.env.STOCK_HOLD_TEST_DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const actor = { id: randomUUID(), roles: ['master'] };

function pauseAtAudit() {
  let entered!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const audit = jest.fn(async () => {
    entered();
    await waiting;
  });
  return { audit, reached, release: () => release() };
}

/** 별도 연결에서 첫 명령의 DB 잠금이 풀리기 전에 둘째 명령을 시작한다. */
async function overlap<T, U>(
  first: () => Promise<T>,
  reached: Promise<void>,
  release: () => void,
  second: () => Promise<U>,
) {
  const firstResult = first().then(
    (value) => ({ status: 'fulfilled' as const, value }),
    (reason: unknown) => ({ status: 'rejected' as const, reason }),
  );
  await Promise.race([
    reached,
    firstResult.then(() => {
      throw new Error('첫 명령이 감사 단계 전에 끝났습니다.');
    }),
  ]);
  let secondFinished = false;
  const secondResult = second()
    .then(
      (value) => ({ status: 'fulfilled' as const, value }),
      (reason: unknown) => ({ status: 'rejected' as const, reason }),
    )
    .then((result) => {
      secondFinished = true;
      return result;
    });

  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(secondFinished).toBe(false);
  } finally {
    release();
  }

  return { first: await firstResult, second: await secondResult };
}

/** 커밋된 시험 행을 경쟁 연결이 읽어야 하므로 폐기형 DB URL이 있을 때만 실행한다. */
describeIfDb('발송 보류와 공급처 직배송 맡기기 경합 (격리 DB)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    wired = wireLogistics(makeDbService(db), 'v2');
  });

  afterAll(async () => {
    await client.end();
  });

  function holdManager(audit: jest.Mock) {
    const service = makeDbService(db);
    return new ShipHoldManager(
      new FulfillmentCommandService(service),
      { logUserActionRequired: audit } as unknown as AuditService,
      wired.workflowGate,
    );
  }

  function directManager(audit: jest.Mock) {
    const service = makeDbService(db);
    return new OneOrderDirectManager(
      new FulfillmentCommandService(service),
      wired.shipmentReservations,
      new FulfillmentInvariantService(),
      { logUserActionRequired: audit } as unknown as AuditService,
      new WaybillRepository(service),
      new FulfillmentWorkflowGate(new ConfigService({ FULFILLMENT_WORKFLOW_MODE: 'v2' })),
      outboxPublisherFor(SHIPMENT_STREAM, service),
      outboxPublisherFor(FULFILLMENT_V2_STREAM, service),
      outboxPublisherFor(FULFILLMENT_STREAM, service),
      outboxPublisherFor(CORE_ORDER_STREAM, service),
      wired.allocationSettler,
    );
  }

  async function world() {
    return db.transaction(async (tx) => {
      const stock = await seedWorld(tx as DbTx, 2);
      const box = await addOrder(tx as DbTx, wired, stock, {
        qty: 1,
        discoveredAt: '2026-01-01T00:00:00Z',
      });
      const supplierId = await seedDirectSupplier(tx as DbTx);
      await tx
        .update(wmsTables.shipments)
        .set({
          recipientSnapshot: {
            recipientName: '시험 수령인',
            phone: '010-0000-0000',
            postalCode: '00000',
            roadAddress: '서울 시험로 1',
            detailAddress: '1층',
          },
        })
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      const [shipment] = await tx
        .select({ manifestVersion: wmsTables.shipments.manifestVersion })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, box.shipmentId));
      return { box, supplierId, manifestVersion: shipment.manifestVersion };
    });
  }

  async function state(shipmentId: string, lineId: string, fulfillmentOrderId: string) {
    const [box] = await db
      .select({ status: wmsTables.shipments.status })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentId));
    const [order] = await db
      .select({ until: wmsTables.fulfillmentOrders.shipHoldUntil })
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.id, fulfillmentOrderId));
    const handoffs = await db
      .select({ id: wmsTables.shipmentLines.shipmentId })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.createdFromLineId, lineId));
    const reservations = await db
      .select({ quantity: wmsTables.stockReservations.quantity })
      .from(wmsTables.stockReservations)
      .where(
        and(
          eq(wmsTables.stockReservations.shipmentLineId, lineId),
          eq(wmsTables.stockReservations.status, 'confirmed'),
        ),
      );
    return { box, order, handoffs, reservations };
  }

  it('보류가 먼저 잠그면 맡기기는 기다렸다가 거절되고 공급처 상자를 만들지 않는다', async () => {
    const { box, supplierId, manifestVersion } = await world();
    const paused = pauseAtAudit();
    const hold = holdManager(paused.audit);
    const direct = directManager(jest.fn().mockResolvedValue(undefined));
    const result = await overlap(
      () => hold.hold(box.shipmentId, { reason: '경합 시험' }, randomUUID(), actor),
      paused.reached,
      paused.release,
      () =>
        direct.takeover(
          box.shipmentId,
          {
            supplierId,
            expectedManifestVersion: manifestVersion,
            reason: '',
            reasonCode: 'out_of_stock_supplier_ships',
          },
          randomUUID(),
          actor,
        ),
    );

    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('rejected');
    if (result.second.status === 'rejected') {
      expect(result.second.reason).toBeInstanceOf(DirectDeliveryNotEligibleError);
    }
    const after = await state(box.shipmentId, box.lineId, box.fulfillmentOrderId);
    expect(after.order.until).not.toBeNull();
    expect(after.box.status).toBe('draft');
    expect(after.handoffs).toHaveLength(0);
    expect(after.reservations.reduce((sum, reservation) => sum + reservation.quantity, 0)).toBe(1);
  });

  it('맡기기가 먼저 잠그면 보류는 기다렸다가 공급처 상자를 보고 거절된다', async () => {
    const { box, supplierId, manifestVersion } = await world();
    const paused = pauseAtAudit();
    const direct = directManager(paused.audit);
    const hold = holdManager(jest.fn().mockResolvedValue(undefined));
    const result = await overlap(
      () =>
        direct.takeover(
          box.shipmentId,
          {
            supplierId,
            expectedManifestVersion: manifestVersion,
            reason: '',
            reasonCode: 'out_of_stock_supplier_ships',
          },
          randomUUID(),
          actor,
        ),
      paused.reached,
      paused.release,
      () => hold.hold(box.shipmentId, { reason: '경합 시험' }, randomUUID(), actor),
    );

    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('rejected');
    if (result.second.status === 'rejected') {
      expect(result.second.reason).toMatchObject({
        response: expect.objectContaining({ reason: 'SUPPLIER_BOX' }),
      });
    }
    const after = await state(box.shipmentId, box.lineId, box.fulfillmentOrderId);
    expect(after.order.until).toBeNull();
    expect(after.box.status).toBe('superseded');
    expect(after.handoffs).toHaveLength(1);
    expect(after.reservations.reduce((sum, reservation) => sum + reservation.quantity, 0)).toBe(0);
  });
});
