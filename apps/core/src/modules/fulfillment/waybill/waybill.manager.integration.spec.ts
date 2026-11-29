import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { and, eq, inArray } from 'drizzle-orm';
import { wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { makeDb, makeDbService } from '../services/__support__';
import {
  seedPlannedShipmentForWaybill,
  fakeCarrierGateway,
  makeSeedDeps,
  WAYBILL_RECIPIENT,
  type SeedDeps,
} from './__support__/waybill-fixtures';
import { CarrierGatewayRegistry } from './carrier/carrier-gateway.registry';
import { CarrierError } from './carrier/carrier-gateway.interface';
import { WaybillRepository } from './waybill.repository';
import { WaybillReader } from './waybill.reader';
import { WaybillIssueMachine } from './waybill-issue.machine';
import { WaybillManager } from './waybill.manager';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import type { HanjinConfig } from './carrier/hanjin/hanjin.config';
import { allocationSettlerOn } from '../stock-allocation/__support__/settler-wiring';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;
const CONFIG: HanjinConfig = {
  clientId: 'CID',
  apiKey: 'AK',
  secretKey: 'SK',
  contractNo: 'CN',
  orderBaseUrl: 'https://o',
  printBaseUrl: 'https://p',
  timeoutMs: 15000,
  sender: { name: '보내는이', zip: '06236', baseAddress: '테헤란로 1', detailAddress: '10층', tel: '02-100-2000' },
  boxType: 'A',
  payType: 'PP',
  returnPayType: 'CT',
  labelType: 'NS',
};
const actor = { id: randomUUID(), roles: ['master'] };

describeIfDb('WaybillManager.issueForShipment (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let deps: SeedDeps;

  // dbService 는 필수(optional 아님) — issueForShipment 가 commands.execute 밖에서 this.dbService.run(...) 을
  // 호출하므로 생략하면 런타임에 undefined 가 된다. svc 를 마지막 인자로 명시 전달한다.
  function manager(registry: CarrierGatewayRegistry): WaybillManager {
    const svc = makeDbService(db);
    const repo = new WaybillRepository(svc);
    return new WaybillManager(
      new WaybillReader(svc),
      repo,
      new WaybillIssueMachine(repo, registry, svc),
      registry,
      new FulfillmentCommandService(svc),
      CONFIG,
      svc,
      allocationSettlerOn(svc),
    );
  }

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    deps = makeSeedDeps(db);
  });
  afterAll(async () => {
    await client.end();
  });

  it('issues to registered on happy path (durable row + inline drive)', async () => {
    const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
    const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
    const wb = await mgr.issueForShipment(
      seed.shipmentId,
      { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
      `idem-${randomUUID()}`,
      actor,
    );
    expect(wb.status).toBe('registered');
    expect(wb.trackingNo).toMatch(/^WBL-/);
    expect(wb.custOrdNo).toMatch(/^AY/);
  });

  it('leaves a durable failed row on definitive rejection', async () => {
    const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
    const gw = fakeCarrierGateway({
      allocate: () => {
        throw new CarrierError('x', 'definitive_rejection', { code: 'ERROR-04' });
      },
    });
    const mgr = manager(new CarrierGatewayRegistry([gw]));
    const wb = await mgr.issueForShipment(
      seed.shipmentId,
      { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
      `idem-${randomUUID()}`,
      actor,
    );
    expect(wb.status).toBe('failed');
    const [row] = await db.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.id, wb.id));
    expect(row.lastError).toContain('ERROR-04');
  });

  it('rejects a stale manifest version', async () => {
    const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
    const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
    await expect(
      mgr.issueForShipment(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion + 1 },
        `idem-${randomUUID()}`,
        actor,
      ),
    ).rejects.toThrow(/WAYBILL_STALE_MANIFEST_VERSION/);
  });

  it('rejects a second active waybill', async () => {
    const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
    const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
    await mgr.issueForShipment(
      seed.shipmentId,
      { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
      `idem-${randomUUID()}`,
      actor,
    );
    await expect(
      mgr.issueForShipment(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
        `idem-${randomUUID()}`,
        actor,
      ),
    ).rejects.toThrow(/WAYBILL_ACTIVE_EXISTS/);
  });

  describe('registerManual', () => {
    it('registers a manual waybill immediately without carrier calls or profile completeness', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      // 게이트웨이가 던지도록 해도 manual 은 호출 안 함을 증명
      const gw = fakeCarrierGateway({
        allocate: () => {
          throw new Error('should not be called');
        },
      });
      const mgr = manager(new CarrierGatewayRegistry([gw]));
      const wb = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `MANUAL-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      expect(wb.source).toBe('manual');
      expect(wb.status).toBe('registered');
    });

    it('rejects a duplicate live tracking number', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const seed2 = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const tn = `MANUAL-${randomUUID().slice(0, 8)}`;
      await mgr.registerManual(
        seed.shipmentId,
        { carrier: 'HANJIN', trackingNo: tn, expectedManifestVersion: seed.manifestVersion },
        `idem-${randomUUID()}`,
        actor,
      );
      await expect(
        mgr.registerManual(
          seed2.shipmentId,
          { carrier: 'HANJIN', trackingNo: tn, expectedManifestVersion: seed2.manifestVersion },
          `idem-${randomUUID()}`,
          actor,
        ),
      ).rejects.toThrow(/WAYBILL_TRACKING_EXISTS/);
    });
  });

  describe('void + reissue', () => {
    it('voids a registered waybill before dispatch', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const wb = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      const voided = await mgr.void(wb.id, { reason: 'wrong address' }, `idem-${randomUUID()}`, actor);
      expect(voided.status).toBe('voided');
      expect(voided.voidedAt).toBeTruthy();
    });

    it('운영자 무효화는 고른 사유로 작업 기록을 남기고, 자동 무효화는 남기지 않는다', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const register = () =>
        mgr.registerManual(
          seed.shipmentId,
          {
            carrier: 'HANJIN',
            trackingNo: `M-${randomUUID().slice(0, 8)}`,
            expectedManifestVersion: seed.manifestVersion,
          },
          `idem-${randomUUID()}`,
          actor,
        );
      const operationsOf = () =>
        db
          .select({
            type: wmsTables.shipmentOperations.type,
            status: wmsTables.shipmentOperations.status,
            reason: wmsTables.shipmentOperations.reason,
            reasonCode: wmsTables.shipmentOperations.reasonCode,
            note: wmsTables.shipmentOperations.note,
            operatorId: wmsTables.shipmentOperations.operatorId,
          })
          .from(wmsTables.shipmentOperations)
          .innerJoin(
            wmsTables.shipmentOperationMembers,
            eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
          )
          .where(
            and(
              eq(wmsTables.shipmentOperationMembers.shipmentId, seed.shipmentId),
              inArray(wmsTables.shipmentOperations.type, ['waybill_void', 'waybill_reissue']),
            ),
          );

      const automatic = await register();
      await mgr.void(automatic.id, { reason: 'withdrawn:excluded' }, `idem-${randomUUID()}`, actor);
      expect(await operationsOf()).toEqual([]);

      const byOperator = await register();
      await mgr.void(byOperator.id, { reason: '' }, `idem-${randomUUID()}`, actor, undefined, {
        type: 'waybill_void',
        reason: '',
        reasonCode: 'label_damaged',
        note: '현장 프린터 걸림',
      });
      expect(await operationsOf()).toEqual([
        {
          type: 'waybill_void',
          status: 'completed',
          reason: '송장 출력 불량·분실',
          reasonCode: 'label_damaged',
          note: '현장 프린터 걸림',
          operatorId: actor.id,
        },
      ]);
    });

    it('모르는 사유 코드면 송장을 무효로 하지 않는다', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const wb = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      await expect(
        mgr.void(wb.id, { reason: 'x' }, `idem-${randomUUID()}`, actor, undefined, {
          type: 'waybill_void',
          reason: 'x',
          reasonCode: 'nope',
        }),
      ).rejects.toThrow(/Unknown reason code/);
      const [row] = await db.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.id, wb.id));
      expect(row.status).toBe('registered');
    });

    it('rejects voiding a used waybill', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const wb = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      await db.update(wmsTables.waybills).set({ status: 'used' }).where(eq(wmsTables.waybills.id, wb.id));
      await expect(mgr.void(wb.id, { reason: 'x' }, `idem-${randomUUID()}`, actor)).rejects.toThrow(
        /WAYBILL_ALREADY_DISPATCHED/,
      );
    });

    it('reissue voids the active waybill and issues a fresh one', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const first = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      const second = await mgr.reissue(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
        `idem-${randomUUID()}`,
        actor,
      );
      expect(second.id).not.toBe(first.id);
      expect(second.status).toBe('registered');
      const [old] = await db.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.id, first.id));
      expect(old.status).toBe('voided');
      const recorded = await db
        .select({ type: wmsTables.shipmentOperations.type, reason: wmsTables.shipmentOperations.reason })
        .from(wmsTables.shipmentOperations)
        .innerJoin(
          wmsTables.shipmentOperationMembers,
          eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
        )
        .where(
          and(
            eq(wmsTables.shipmentOperationMembers.shipmentId, seed.shipmentId),
            inArray(wmsTables.shipmentOperations.type, ['waybill_void', 'waybill_reissue']),
          ),
        );
      expect(recorded).toEqual([{ type: 'waybill_reissue', reason: '송장 재발급' }]);
    });

    it('reissue over a used active waybill rejects with ALREADY_DISPATCHED (not ABANDON_NOT_ALLOWED)', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const wb = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      await db.update(wmsTables.waybills).set({ status: 'used' }).where(eq(wmsTables.waybills.id, wb.id));
      await expect(
        mgr.reissue(
          seed.shipmentId,
          { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
          `idem-${randomUUID()}`,
          actor,
        ),
      ).rejects.toThrow(/WAYBILL_ALREADY_DISPATCHED/);
    });
  });

  // 상자 상세의 «중단하고 다시 발급»(#1241)이 부르는 순서 그대로: 멈춤 → abandon → 새 키로 issue.
  describe('운영자 abandon 뒤 재발급', () => {
    const stuckGateway = () =>
      fakeCarrierGateway({
        register: () => {
          throw new CarrierError('timeout', 'unknown_outcome', {});
        },
      });

    async function stuckAllocated() {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const stuck = await manager(new CarrierGatewayRegistry([stuckGateway()])).issueForShipment(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
        `idem-${randomUUID()}`,
        actor,
      );
      expect(stuck.status).toBe('allocated');
      return { seed, stuck };
    }

    // 등록 응답만 잃었을 수 있다 — 끊고 새로 받으면 같은 상자의 주문이 한진에 둘 남는다.
    it('내용이 그대로인 멈춘 allocated 는 끊지 못하고, 같은 번호로 이어 등록한다', async () => {
      const { seed, stuck } = await stuckAllocated();
      const registered: string[] = [];
      const mgr = manager(
        new CarrierGatewayRegistry([
          fakeCarrierGateway({
            allocate: () => Promise.reject(new Error('새 번호를 받으면 안 된다')),
            register: (waybillNo: string) => {
              registered.push(waybillNo);
              return Promise.resolve({ kind: 'already_registered' as const });
            },
          }),
        ]),
      );

      await expect(mgr.abandon(stuck.id, { reason: '한진 응답 없음' }, `idem-${randomUUID()}`, actor)).rejects.toThrow(
        /WAYBILL_ABANDON_NOT_ALLOWED: .* resumes with the same number/,
      );

      const resumed = await mgr.resumeActive(seed.shipmentId, {
        carrier: 'HANJIN',
        expectedManifestVersion: seed.manifestVersion,
      });
      expect(resumed?.id).toBe(stuck.id);
      expect(resumed?.status).toBe('registered');
      expect(resumed?.trackingNo).toBe(stuck.trackingNo);
      expect(registered).toEqual([stuck.trackingNo]);
    });

    it('택배사 연동이 비어 이어 갈 수 없는 allocated 는 끊을 수 있다', async () => {
      const { stuck } = await stuckAllocated();
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway({ isConfigured: () => false })]));

      const abandoned = await mgr.abandon(stuck.id, { reason: '연동 꺼짐' }, `idem-${randomUUID()}`, actor);
      expect(abandoned.status).toBe('abandoned');
    });

    it('한진에 넣기 전(pending)은 끊고 새 번호로 발급한다', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const stuck = await manager(
        new CarrierGatewayRegistry([
          fakeCarrierGateway({
            allocate: () => {
              throw new CarrierError('timeout', 'unknown_outcome', {});
            },
          }),
        ]),
      ).issueForShipment(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
        `idem-${randomUUID()}`,
        actor,
      );
      expect(stuck.status).toBe('pending');
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));

      const abandoned = await mgr.abandon(stuck.id, { reason: '한진 응답 없음' }, `idem-${randomUUID()}`, actor);
      expect(abandoned.status).toBe('abandoned');
      expect(abandoned.lastError).toBe('abandoned by operator: 한진 응답 없음');

      const fresh = await mgr.issueForShipment(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
        `idem-${randomUUID()}`,
        actor,
      );
      expect(fresh.id).not.toBe(stuck.id);
      expect(fresh.status).toBe('registered');
    });

    it('상자 내용이 바뀌어 이어 갈 수 없는 행(NEEDS_REVIEW)도 끊고 지금 내용으로 발급한다', async () => {
      const { seed, stuck } = await stuckAllocated();
      const next = seed.manifestVersion + 1;
      await db
        .update(wmsTables.shipments)
        .set({ manifestVersion: next })
        .where(eq(wmsTables.shipments.id, seed.shipmentId));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      await expect(
        mgr.resumeActive(seed.shipmentId, { carrier: 'HANJIN', expectedManifestVersion: next }),
      ).rejects.toThrow(/WAYBILL_NEEDS_REVIEW/);

      await mgr.abandon(stuck.id, { reason: '내용 변경' }, `idem-${randomUUID()}`, actor);
      // 출고 준비 화면의 «다시 시도»가 가는 길 — 활성 행이 없으면 null 을 받고 새로 발급한다.
      await expect(
        mgr.resumeActive(seed.shipmentId, { carrier: 'HANJIN', expectedManifestVersion: next }),
      ).resolves.toBeNull();
      const fresh = await mgr.issueForShipment(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: next },
        `idem-${randomUUID()}`,
        actor,
      );
      expect(fresh.status).toBe('registered');
      expect(fresh.manifestVersion).toBe(next);
    });

    it('그 사이 등록이 끝난 행은 끊지 않는다', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const wb = await mgr.issueForShipment(
        seed.shipmentId,
        { carrier: 'HANJIN', expectedManifestVersion: seed.manifestVersion },
        `idem-${randomUUID()}`,
        actor,
      );
      await expect(mgr.abandon(wb.id, { reason: 'x' }, `idem-${randomUUID()}`, actor)).rejects.toThrow(
        /WAYBILL_ABANDON_NOT_ALLOWED: .* is registered/,
      );
    });

    it('재발급이 등록 전에 멈추면 같은 재발급은 거절되고, 발급 단계 키로 그 송장을 이어 받는다', async () => {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const first = await manager(new CarrierGatewayRegistry([fakeCarrierGateway()])).registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      const key = `idem-${randomUUID()}`;
      const opts = { carrier: 'HANJIN' as const, expectedManifestVersion: seed.manifestVersion };
      const stuck = await manager(new CarrierGatewayRegistry([stuckGateway()])).reissue(
        seed.shipmentId,
        opts,
        key,
        actor,
      );
      expect(stuck.status).toBe('allocated');

      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      await expect(mgr.reissue(seed.shipmentId, opts, key, actor)).rejects.toThrow(/WAYBILL_ABANDON_NOT_ALLOWED/);

      const resumed = await mgr.issueForShipment(seed.shipmentId, opts, `${key}:issue`, actor);
      expect(resumed.id).toBe(stuck.id);
      expect(resumed.status).toBe('registered');

      const rows = await db
        .select({ id: wmsTables.waybills.id, status: wmsTables.waybills.status })
        .from(wmsTables.waybills)
        .where(eq(wmsTables.waybills.shipmentId, seed.shipmentId));
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row.id === first.id)?.status).toBe('voided');
    });
  });

  describe('seam: assertDispatchable + markUsed', () => {
    async function registered(mgr: WaybillManager) {
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const wb = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      return { seed, wb };
    }

    it('assertDispatchable returns the active registered waybill', async () => {
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const { seed, wb } = await registered(mgr);
      const got = await mgr.assertDispatchable(seed.shipmentId);
      expect(got.id).toBe(wb.id);
    });

    it('assertDispatchable rejects a stale recipient hash', async () => {
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const { seed } = await registered(mgr);
      await db
        .update(wmsTables.shipments)
        .set({ recipientSnapshot: { ...WAYBILL_RECIPIENT, detailAddress: 'CHANGED' } })
        .where(eq(wmsTables.shipments.id, seed.shipmentId));
      await expect(mgr.assertDispatchable(seed.shipmentId)).rejects.toThrow(/WAYBILL_STALE/);
    });

    it('markUsed transitions registered→used and is idempotent', async () => {
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const { seed, wb } = await registered(mgr);
      await mgr.markUsed(seed.shipmentId);
      await mgr.markUsed(seed.shipmentId); // 멱등
      const [row] = await db.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.id, wb.id));
      expect(row.status).toBe('used');
    });

    it('markUsed throws when no dispatchable waybill', async () => {
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      await expect(mgr.markUsed(seed.shipmentId)).rejects.toThrow(/WAYBILL_NOT_DISPATCHABLE/);
    });
  });

  describe('voidForRecall', () => {
    it('voidForRecall: used 운송장을 voided 로 전이한다', async () => {
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const wb = await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      await db.update(wmsTables.waybills).set({ status: 'used' }).where(eq(wmsTables.waybills.id, wb.id));

      const out = await mgr.voidForRecall(seed.shipmentId, { reason: 'recall_test' }, `idem-${randomUUID()}`, actor);

      expect(out.status).toBe('voided');
      const [row] = await db.select().from(wmsTables.waybills).where(eq(wmsTables.waybills.id, wb.id));
      expect(row.status).toBe('voided');
      expect(row.voidedAt).not.toBeNull();
    });

    it('voidForRecall: 활성 used 운송장이 없으면 NOT_DISPATCHABLE 로 거부한다', async () => {
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const seed = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      // registered(발송 전) 상태만 존재 → used 아님
      await mgr.registerManual(
        seed.shipmentId,
        {
          carrier: 'HANJIN',
          trackingNo: `M-${randomUUID().slice(0, 8)}`,
          expectedManifestVersion: seed.manifestVersion,
        },
        `idem-${randomUUID()}`,
        actor,
      );
      await expect(mgr.voidForRecall(seed.shipmentId, { reason: 'x' }, `idem-${randomUUID()}`, actor)).rejects.toThrow(
        /WAYBILL_NOT_DISPATCHABLE/,
      );
    });
  });

  describe('issueBatch', () => {
    it('issues multiple shipments and returns per-item results', async () => {
      const s1 = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const s2 = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const results = await mgr.issueBatch(
        [s1.shipmentId, s2.shipmentId],
        { carrier: 'HANJIN' },
        `batch-${randomUUID()}`,
        actor,
      );
      expect(results).toHaveLength(2);
      expect(results.map((r) => r.shipmentId)).toEqual([s1.shipmentId, s2.shipmentId]);
      expect(results.every((r) => r.status === 'registered')).toBe(true);
    });

    it('records a per-item reason on failure without aborting the batch', async () => {
      const s1 = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const s2 = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      let call = 0;
      const gw = fakeCarrierGateway({
        allocate: () => {
          call += 1;
          if (call === 1) throw new CarrierError('x', 'definitive_rejection', { code: 'ERROR-04' });
          return Promise.resolve({ waybillNo: `WBL-${randomUUID().slice(0, 8)}`, labelData: {} });
        },
      });
      const mgr = manager(new CarrierGatewayRegistry([gw]));
      const results = await mgr.issueBatch(
        [s1.shipmentId, s2.shipmentId],
        { carrier: 'HANJIN' },
        `batch-${randomUUID()}`,
        actor,
      );
      expect(results).toHaveLength(2);
      const failed = results.filter((r) => r.status === 'failed');
      expect(failed).toHaveLength(1);
      expect(failed[0].reason).toContain('ERROR-04');
    });

    // 위 'records a per-item reason on failure' 는 definitive_rejection 이 machine.driveAllocate 내부에서 잡혀
    // durable 'failed' 행으로 남는 케이스라 issueForShipment 가 정상 resolve 하고, runOne 의 SUCCESS 분기(wb.status
    // 읽기)만 exercise 한다 — runOne 자신의 try/catch 는 검증되지 않는다. 여기서는 존재하지 않는 shipmentId 로
    // loadIssueContext(reader) 가 진짜 throw(NotFoundError/SHIPMENT_NOT_FOUND) 하게 만들어 runOne 의 catch 분기를
    // 직접 태운다: 배치가 중단되지 않고, 그 항목만 status:'failed' + reason 에 에러 메시지가 남아야 한다(§10).
    it('catches a genuinely thrown exception mid-batch without aborting it', async () => {
      const s1 = await db.transaction((tx) => seedPlannedShipmentForWaybill(tx as never, deps));
      const bogusShipmentId = randomUUID();
      const mgr = manager(new CarrierGatewayRegistry([fakeCarrierGateway()]));
      const results = await mgr.issueBatch(
        [s1.shipmentId, bogusShipmentId],
        { carrier: 'HANJIN' },
        `batch-${randomUUID()}`,
        actor,
      );
      expect(results).toHaveLength(2);
      expect(results.map((r) => r.shipmentId)).toEqual([s1.shipmentId, bogusShipmentId]);
      const [validResult, bogusResult] = results;
      expect(validResult.status).toBe('registered');
      expect(bogusResult.status).toBe('failed');
      expect(bogusResult.trackingNo).toBeNull();
      expect(bogusResult.reason).toContain('WAYBILL_SHIPMENT_NOT_FOUND');
    });
  });
});
