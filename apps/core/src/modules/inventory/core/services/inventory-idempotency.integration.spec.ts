import { Server } from 'http';
import { Request } from 'express';
import { InboundReceiptStateReader } from '../../inbound/services/inbound-receipt-state.reader';
import { Test } from '@nestjs/testing';
import { INestApplication, NotFoundException } from '@nestjs/common';
import * as request from 'supertest';
import { InboundController } from '../../inbound/controllers/inbound.controllers';
import { InboundPutawayReader } from '../../inbound/services/inbound-putaway.reader';
import { MovementController } from '../../movement/controllers/movement.controller';
import { outboxPublisherFor } from '../../../fulfillment/outbox/__support__/outbox-publisher.factory';
import { INVENTORY_STREAM } from '@packages/event-contracts/streams';
import { eq, and } from 'drizzle-orm';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { randomUUID } from 'crypto';
import { MovementService } from '../../movement/services/movement.service';
import { ConflictError } from '@app/shared';
import { DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { BatchControlledStockGuard } from './batch-controlled-stock.guard';
import { StockEventStore } from '../repositories/stock-event.store';
import { DeferredStockAllocation } from '../../shared/ports/stock-allocation.port';
import { InventoryCommandService } from './inventory-command.service';
import { LocationService } from './location.service';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { InventoryIdempotencyService } from './inventory-idempotency.service';
import { SkuCatalogReader } from '../../sku-catalog/services/sku-catalog.reader';
import { SkuCatalogManager } from '../../sku-catalog/services/sku-catalog.manager';
import { SkuCatalogService } from '../../sku-catalog/services/sku-catalog.service';
import { InboundService } from '../../inbound/services/inbound.service';
import { InboundReceiptKernel } from '../../inbound/kernel/inbound-receipt.kernel';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
class Rollback extends Error {}

describeIfDb('inventory idempotency (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  let sql: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let inbound: InboundService;
  let idempotency: InventoryIdempotencyService;
  let movement: MovementService;
  let app: INestApplication;

  beforeAll(async () => {
    sql = postgres(DATABASE_URL as string, { max: 4 });
    db = drizzle(sql, { schema: wmsSchema });
    const dbService = {
      db,
      run: async (fn: (t: DbTx) => Promise<unknown>, t?: DbTx) => (t ? fn(t) : db.transaction(fn)),
    } as unknown as DbService<typeof wmsSchema>;
    const outbox = outboxPublisherFor(INVENTORY_STREAM, dbService);
    const sellable = new ProductSellableQuantityService(dbService as never, outbox);
    const eventStore = new StockEventStore(dbService, sellable, new DeferredStockAllocation());
    const location = new LocationService(dbService);
    const command = new InventoryCommandService(dbService, eventStore, outbox, location);
    const skuReader = new SkuCatalogReader(dbService);
    const skuManager = new SkuCatalogManager(dbService, skuReader, sellable);
    const skuCatalog = new SkuCatalogService(skuReader, skuManager);
    idempotency = new InventoryIdempotencyService(dbService);
    movement = new MovementService(dbService, eventStore, idempotency);
    inbound = new InboundService(
      dbService,
      skuCatalog,
      eventStore,
      idempotency,
      new InboundReceiptKernel(command, location, eventStore, new BatchControlledStockGuard()),
    );
    const module = await Test.createTestingModule({
      controllers: [InboundController, MovementController],
      providers: [
        { provide: InboundService, useValue: inbound },
        { provide: MovementService, useValue: movement },
        { provide: InboundPutawayReader, useValue: {} },
        { provide: InboundReceiptStateReader, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((req: Request & { user?: { id: string } }, _res: unknown, next: () => void) => {
      req.user = { id: '00000000-0000-4000-8000-000000000001' };
      next();
    });
    app.useLogger(false);
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    await sql.end();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      db.transaction(async (tx) => {
        await fn(tx);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  // 시드: 창고 + holder + SKU 생성 (재고는 각 케이스가 필요에 맞게 스스로 입고)
  async function seed(tx: DbTx) {
    const [wh] = await tx
      .insert(wmsTables.warehouses)
      .values({ name: `it-wh-${randomUUID().slice(0, 8)}` })
      .returning();
    const [h] = await tx
      .insert(wmsTables.holders)
      .values({ name: `it-h-${randomUUID().slice(0, 8)}` })
      .returning();
    const [sku] = await tx
      .insert(wmsTables.skus)
      .values({ name: 'it-sku', code: `IT-${randomUUID()}`, holderId: h.id })
      .returning();
    return { wh, sku };
  }

  it('simpleInbound 같은 키 2회 → 두 응답 deep-equal, stock_events 1건, inbound_receipts 1건', async () => {
    await inRollbackTx(async (tx) => {
      const { wh, sku } = await seed(tx);
      const dto = {
        warehouseId: wh.id,
        items: [{ skuId: sku.id, quantity: 5 }],
        idempotencyKey: randomUUID(),
      };

      const r1 = await inbound.simpleInbound(dto, tx);
      const r2 = await inbound.simpleInbound(dto, tx);
      // r2는 jsonb round-trip(Date → ISO 문자열)을 거친 replay 응답이라 r1(Date 객체 포함,
      // live 핸들러 응답)과 객체 동일(toEqual)이 아니다 — wire-equivalent(직렬화 동등)일 뿐.
      // HTTP 레이어에서는 둘 다 JSON 응답이라 클라이언트 관점에서는 동일하다.
      expect(r2).toEqual(JSON.parse(JSON.stringify(r1)));

      const events = await tx.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.skuId, sku.id));
      expect(events).toHaveLength(1);

      const receipts = await tx
        .select()
        .from(wmsTables.inboundReceipts)
        .where(eq(wmsTables.inboundReceipts.warehouseId, wh.id));
      expect(receipts).toHaveLength(1);
    });
  });

  it('returnInbound 같은 키 2회 → returnedQty 1회만 증가', async () => {
    await inRollbackTx(async (tx) => {
      const { wh, sku } = await seed(tx);
      // 회송 대상 라인 준비: 별도 키로 먼저 정상 입고
      const receiptDto = {
        warehouseId: wh.id,
        items: [{ skuId: sku.id, quantity: 10 }],
        idempotencyKey: randomUUID(),
      };
      const { lines } = await inbound.simpleInbound(receiptDto, tx);
      const line = lines[0];

      const returnDto = { lineId: line.id, quantity: 3, idempotencyKey: randomUUID() };
      const r1 = await inbound.returnInbound(returnDto, tx);
      const r2 = await inbound.returnInbound(returnDto, tx);
      expect(r2).toEqual(r1);

      const [updatedLine] = await tx
        .select()
        .from(wmsTables.inboundReceiptLines)
        .where(eq(wmsTables.inboundReceiptLines.id, line.id));
      expect(updatedLine.returnedQty).toBe(3); // 6이 아니라 3 — 두 번째 호출은 replay
    });
  });

  it('returnInbound 의 멱등 기록이 지워진 뒤 같은 키가 다시 와도 회송 수량이 더 오르지 않는다', async () => {
    await inRollbackTx(async (tx) => {
      const { wh, sku } = await seed(tx);
      const { lines } = await inbound.simpleInbound(
        { warehouseId: wh.id, items: [{ skuId: sku.id, quantity: 10 }], idempotencyKey: randomUUID() },
        tx,
      );
      const dto = { lineId: lines[0].id, quantity: 3, idempotencyKey: randomUUID() };
      await inbound.returnInbound(dto, tx);
      await tx
        .delete(wmsTables.inventoryIdempotencyRequests)
        .where(eq(wmsTables.inventoryIdempotencyRequests.key, dto.idempotencyKey));

      await expect(tx.transaction((sp) => inbound.returnInbound(dto, sp))).rejects.toThrow(ConflictError);

      const [line] = await tx
        .select({ returnedQty: wmsTables.inboundReceiptLines.returnedQty })
        .from(wmsTables.inboundReceiptLines)
        .where(eq(wmsTables.inboundReceiptLines.id, lines[0].id));
      expect(line.returnedQty).toBe(3);
    });
  });

  it('같은 키 + 다른 본문 → ConflictError', async () => {
    await inRollbackTx(async (tx) => {
      const { wh, sku } = await seed(tx);
      const key = randomUUID();
      const dto1 = { warehouseId: wh.id, items: [{ skuId: sku.id, quantity: 5 }], idempotencyKey: key };
      const dto2 = { warehouseId: wh.id, items: [{ skuId: sku.id, quantity: 7 }], idempotencyKey: key };

      await inbound.simpleInbound(dto1, tx);
      await expect(inbound.simpleInbound(dto2, tx)).rejects.toThrow(ConflictError);
    });
  });

  // moveImmediately(MovementService) 는 tx 파라미터가 없어 rollback-tx 하네스로 같은 tx 2회 호출을 만들 수 없다
  // (내부적으로 dbService.run 이 own transaction 을 새로 연다 — 브리프 케이스 4 주석 참조).
  // MovementService 의 배선(엔드포인트 'movement.move' 로 withIdempotency 호출)은
  // movement.service.idempotency.spec.ts 단위 스펙으로 이미 검증됨.
  // 여기서는 moveImmediately 가 실제로 위임하는 InventoryIdempotencyService.withIdempotency 자체를
  // 같은 endpoint('movement.move')로 같은 tx 안에서 2회 호출해, 래퍼의 DB-레벨 replay 동작을 검증한다.
  it('movement.move 엔드포인트 키 2회 → 두 번째는 저장된 응답 replay (핸들러 재실행 없음)', async () => {
    await inRollbackTx(async (tx) => {
      const key = randomUUID();
      const dto = {
        lines: [{ skuId: randomUUID(), fromLocationId: randomUUID(), toLocationId: randomUUID(), quantity: 1 }],
        idempotencyKey: key,
      };
      let handlerCalls = 0;
      const handler = (): Promise<{ jobId: string }> => {
        handlerCalls += 1;
        return Promise.resolve({ jobId: `job-${handlerCalls}` });
      };

      const r1 = await idempotency.withIdempotency('movement.move', key, dto, handler, tx);
      const r2 = await idempotency.withIdempotency('movement.move', key, dto, handler, tx);

      expect(handlerCalls).toBe(1); // 두 번째 호출은 handler 를 재실행하지 않음
      expect(r2).toEqual(r1);

      const rows = await tx
        .select()
        .from(wmsTables.inventoryIdempotencyRequests)
        .where(
          and(
            eq(wmsTables.inventoryIdempotencyRequests.endpoint, 'movement.move'),
            eq(wmsTables.inventoryIdempotencyRequests.key, key),
          ),
        );
      expect(rows).toHaveLength(1);
      expect(rows[0].response).toEqual(r1);
    });
  });
  it('v2 inbound concurrent replay records one receipt and authenticated actor', async () => {
    const { wh, sku } = await db.transaction((tx) => seed(tx));
    const actorId = randomUUID();
    const dto = {
      contractVersion: 2,
      warehouseId: wh.id,
      items: [{ skuId: sku.id, quantity: 5 }],
      idempotencyKey: randomUUID(),
    };
    const [first, replay] = await Promise.all([
      inbound.simpleInbound(dto, undefined, actorId),
      inbound.simpleInbound(dto, undefined, actorId),
    ]);
    expect(JSON.parse(JSON.stringify(first))).toEqual(JSON.parse(JSON.stringify(replay)));
    const receipts = await db
      .select()
      .from(wmsTables.inboundReceipts)
      .where(eq(wmsTables.inboundReceipts.warehouseId, wh.id));
    expect(receipts).toHaveLength(1);
    const [journal] = await db
      .select()
      .from(wmsTables.stockJournals)
      .where(eq(wmsTables.stockJournals.id, receipts[0].journalId!));
    expect(journal.actorId).toBe(actorId);
    await expect(inbound.simpleInbound(dto, undefined, randomUUID())).rejects.toThrow(ConflictError);
    const events = await db.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.skuId, sku.id));
    expect(events).toHaveLength(1);
  });

  it('v2 movement preserves warehouse total, records authenticated actor, and replays once', async () => {
    const { wh, sku } = await db.transaction((tx) => seed(tx));
    // Replay tests use free shelf stock; system-origin arrivals must go through putaway.
    const [source] = await db
      .insert(wmsTables.locations)
      .values({ warehouseId: wh.id, code: `SOURCE-${randomUUID()}`, locationType: 'zone' })
      .returning();
    const arrival = await inbound.individualInbound({
      warehouseId: wh.id,
      skuId: sku.id,
      quantity: 5,
      locationId: source.id,
      idempotencyKey: randomUUID(),
    });
    const [dest] = await db
      .insert(wmsTables.locations)
      .values({ warehouseId: wh.id, code: `V2-${randomUUID()}`, locationType: 'zone' })
      .returning();
    const actorId = randomUUID();
    const dto = {
      contractVersion: 2,
      actorId: randomUUID(),
      warehouseId: wh.id,
      idempotencyKey: randomUUID(),
      lines: [{ skuId: sku.id, quantity: 3, fromLocationId: arrival.receipt.locationId!, toLocationId: dest.id }],
    };
    const [first, replay] = await Promise.all([
      movement.moveImmediately(dto, actorId),
      movement.moveImmediately(dto, actorId),
    ]);
    expect(first.job.id).toBe(replay.job.id);
    expect(first.job.actorId).toBe(actorId);
    const ledgers = await db
      .select()
      .from(wmsTables.stockLedgers)
      .where(and(eq(wmsTables.stockLedgers.skuId, sku.id), eq(wmsTables.stockLedgers.stockState, 'ON_HAND')));
    expect(ledgers.find((line) => line.locationId === dest.id)?.qty).toBe(3);
    expect(ledgers.find((line) => line.locationId === arrival.receipt.locationId)?.qty).toBe(2);
    await expect(movement.moveImmediately(dto, randomUUID())).rejects.toThrow(ConflictError);
  });
  it.each([1, 2])('HTTP inbound variants serialize committed JSONB replay for contract %s', async (contractVersion) => {
    for (const route of ['simple', 'simple-fullscan', 'individual']) {
      const { wh, sku } = await db.transaction((tx) => seed(tx));
      const dto = {
        contractVersion,
        warehouseId: wh.id,
        idempotencyKey: randomUUID(),
        ...(route === 'individual' ? { skuId: sku.id, quantity: 2 } : { items: [{ skuId: sku.id, quantity: 2 }] }),
      };
      const first = await request(app.getHttpServer() as Server)
        .post(`/inbound/${route}`)
        .send(dto)
        .expect(201);
      const replay = await request(app.getHttpServer() as Server)
        .post(`/inbound/${route}`)
        .send(dto)
        .expect(201);
      expect(replay.body).toEqual(first.body);
    }
  });
  it('HTTP movement serializes the original committed result on replay', async () => {
    const { wh, sku } = await db.transaction((tx) => seed(tx));
    // Replay tests use free shelf stock; system-origin arrivals must go through putaway.
    const [source] = await db
      .insert(wmsTables.locations)
      .values({ warehouseId: wh.id, code: `SOURCE-${randomUUID()}`, locationType: 'zone' })
      .returning();
    const arrival = await inbound.individualInbound({
      warehouseId: wh.id,
      skuId: sku.id,
      quantity: 2,
      locationId: source.id,
      idempotencyKey: randomUUID(),
    });
    const [dest] = await db
      .insert(wmsTables.locations)
      .values({ warehouseId: wh.id, code: `HTTP-${randomUUID()}`, locationType: 'zone' })
      .returning();
    const dto = {
      contractVersion: 2,
      warehouseId: wh.id,
      idempotencyKey: randomUUID(),
      lines: [{ skuId: sku.id, quantity: 2, fromLocationId: arrival.receipt.locationId!, toLocationId: dest.id }],
    };
    const first = await request(app.getHttpServer() as Server)
      .post('/movement/move')
      .send(dto)
      .expect(201);
    const replay = await request(app.getHttpServer() as Server)
      .post('/movement/move')
      .send(dto)
      .expect(201);
    expect(replay.body).toEqual(first.body);
  });

  /** 창고만 있고 SKU 는 아직 없는 상태 — register 를 부르면 같은 id 로 생긴다 */
  async function unregisteredSku() {
    const { wh, sku } = await db.transaction((tx) => seed(tx));
    const skuId = randomUUID();
    const register = () =>
      db
        .insert(wmsTables.skus)
        .values({ id: skuId, name: 'it-sku', code: `IT-${randomUUID()}`, holderId: sku.holderId });

    return { wh, skuId, register };
  }

  it.each([1, 2])('거절한 간편입고는 다시 와도 반영하지 않는다 (계약 v%i)', async (contractVersion) => {
    const { wh, skuId, register } = await unregisteredSku();
    const actorId = randomUUID();
    const dto = {
      contractVersion,
      warehouseId: wh.id,
      items: [{ skuId, quantity: 5 }],
      idempotencyKey: randomUUID(),
    };
    await expect(inbound.simpleInbound(dto, undefined, actorId)).rejects.toMatchObject({
      constructor: NotFoundException,
      message: `SKU ${skuId} not found`,
    });
    await register();

    await expect(inbound.simpleInbound(dto, undefined, actorId)).rejects.toMatchObject({
      message: '이미 거절된 요청이에요. 필요하면 새로 해 주세요.',
    });

    const events = await db.select().from(wmsTables.stockEvents).where(eq(wmsTables.stockEvents.skuId, skuId));

    expect(events).toEqual([]);
    await expect(
      inbound.simpleInbound({ ...dto, idempotencyKey: randomUUID() }, undefined, actorId),
    ).resolves.toBeDefined();
  });

  it('거절한 개별입고는 지금처럼 같은 키로 다시 할 수 있다', async () => {
    const { wh, skuId, register } = await unregisteredSku();
    const dto = { warehouseId: wh.id, skuId, quantity: 5, idempotencyKey: randomUUID() };
    await expect(inbound.individualInbound(dto)).rejects.toBeInstanceOf(NotFoundException);
    await register();
    await expect(inbound.individualInbound(dto)).resolves.toBeDefined();
  });
});
