import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbService, InjectTypedDb } from '@app/db';
import { carrierEnum, DbTx, inventorySchema, inventoryTables } from '../../inventory/schema/inventory.schema';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { HANJIN_CONFIG } from './waybill.tokens';
import type { HanjinConfig } from './carrier/hanjin/hanjin.config';
import type { CarrierCode } from './carrier/carrier-gateway.interface';
import { CarrierGatewayRegistry } from './carrier/carrier-gateway.registry';
import { assembleWaybillRequest, parseRecipient, senderPreviewOf } from './waybill-request.assembler';
import { WaybillIssueMachine } from './waybill-issue.machine';
import { WaybillReader } from './waybill.reader';
import { WaybillRepository } from './waybill.repository';
import { WAYBILL, WAYBILL_DISPATCHABLE_STATUSES } from './waybill.constants';
import type { BatchResultItem, SenderPreview, WaybillRow } from './waybill.types';
import { warehouseIdOf } from '../shipment/shipment-owner';
import { resolveOperationReason } from '../shipment/shipment-operation-reasons';
import { transitionShipments } from '../shipment/shipment-lifecycle';
import { ACTIVE_WORK_ITEM_STATUSES } from '../services/work-item-status';
import { StockAllocationSettler } from '../stock-allocation/allocation-settler';
import { readShipmentStockKeys } from '../stock-allocation/allocation-inputs.reader';

/** 사유 없이 온 재발급(옛 화면)의 작업 기록 문구 */
const REISSUE_DEFAULT_REASON = '송장 재발급';

export interface IssueOpts {
  carrier: CarrierCode;
  expectedManifestVersion: number;
}
export type Actor = { id: string; roles: string[] };

/** 운영자가 고른 무효화·재발급 사유. 있으면 작업 기록을 남긴다 — 자동 무효화(박스 빼기·결품 이탈)는 넘기지 않는다. */
export interface WaybillOperationRecord {
  type: 'waybill_void' | 'waybill_reissue';
  reason: string;
  reasonCode?: string;
  requestChannel?: string;
  note?: string;
}

@Injectable()
export class WaybillManager {
  constructor(
    private readonly reader: WaybillReader,
    private readonly repo: WaybillRepository,
    private readonly machine: WaybillIssueMachine,
    private readonly registry: CarrierGatewayRegistry,
    private readonly commands: FulfillmentCommandService,
    @Inject(HANJIN_CONFIG) private readonly config: HanjinConfig,
    @InjectTypedDb<typeof inventorySchema>() private readonly dbService: DbService<typeof inventorySchema>,
    private readonly allocationSettler: StockAllocationSettler,
  ) {}

  // carrier 발급: pending durable 삽입(idempotent, commands.execute) → tx 밖에서 machine.drive(allocate+register).
  // tx? 를 받지 않는다 — carrier HTTP 를 호출자 tx 에 넣을 수 없다.
  async issueForShipment(
    shipmentId: string,
    opts: IssueOpts,
    idempotencyKey: string,
    actor: Actor,
  ): Promise<WaybillRow> {
    const gateway = this.registry.get(opts.carrier);
    if (!gateway || !gateway.isConfigured()) {
      throw new ConflictError(`${WAYBILL.ERROR.CARRIER_NOT_CONFIGURED}: ${opts.carrier}`);
    }

    const { waybillId, request } = await this.commands
      .execute<{ waybillId: string }>(
        {
          commandType: 'shipment.waybill.issue',
          idempotencyKey,
          canonicalRequest: { actorId: actor.id, shipmentId, ...opts },
        },
        async (trx) => {
          // 채널 취소 확정(요청 트랜잭션)과 직렬화한다(#1016 36번 재설계) — 확정이 같은 박스 행을 잠그고 박스를 취소한다.
          // 잠근 뒤 읽으므로 방금 취소된 박스엔 아래 status 검사가 409 를 낸다.
          await trx
            .select({ id: inventoryTables.shipments.id })
            .from(inventoryTables.shipments)
            .where(eq(inventoryTables.shipments.id, shipmentId))
            .for('update');
          const ctx = await this.reader.loadIssueContext(trx, shipmentId);
          if (ctx.status !== 'planned') {
            throw new ConflictError(`${WAYBILL.ERROR.NOT_DISPATCHABLE}: shipment ${ctx.status}`);
          }
          if (ctx.manifestVersion !== opts.expectedManifestVersion) {
            throw new ConflictError(
              `${WAYBILL.ERROR.STALE_MANIFEST_VERSION}: ${ctx.manifestVersion} != ${opts.expectedManifestVersion}`,
            );
          }
          await this.assertNotSellmateShipped(trx, shipmentId);
          const active = await this.reader.getActiveWaybill(trx, shipmentId);
          if (active) {
            // 일시적 거절(ERROR-05/06)로 멈춰 선 pending 행은 «새로 만들지 않고 그 행을 재구동»한다(#914).
            // 이 분기가 없으면 pending 이 활성 슬롯을 붙들어 재발급·수기등록이 전부 409 로 막히고,
            // 운영자에게 남는 복구 경로가 0 이 된다. drive 는 멱등이라 같은 행을 다시 태워도 안전하다.
            if (
              !isRetryableTransientRow(active, ctx.manifestVersion, this.reader.recipientHashOf(ctx.recipientSnapshot))
            ) {
              throw new ConflictError(`${WAYBILL.ERROR.ACTIVE_EXISTS}: ${shipmentId}`);
            }
            return { response: { waybillId: active.id }, resourceType: 'waybill', resourceId: active.id };
          }
          const req = assembleWaybillRequest({
            shipmentId,
            recipientSnapshot: ctx.recipientSnapshot,
            lines: ctx.lines,
            config: this.config,
            entrancePassword: ctx.entrancePassword,
            profileSender: ctx.profileSender,
          });
          const row = await this.repo.insertPending(trx, {
            shipmentId,
            source: 'carrier',
            carrier: opts.carrier,
            custOrdNo: req.custOrdNo,
            manifestVersion: ctx.manifestVersion,
            recipientHash: this.reader.recipientHashOf(ctx.recipientSnapshot),
            senderSnapshot: req.sender,
          });
          return { response: { waybillId: row.id }, resourceType: 'waybill', resourceId: row.id };
        },
      )
      .then(async (r) => {
        // 커맨드 밖에서 request 재조립(멱등 replay 시에도 동일). 커맨드 핸들러의 지역변수는 replay 시 실행되지 않아
        // 사용할 수 없다 — drive 는 저장된 pending 행 기준으로 동작하므로 재조립 request 로 충분하다.
        const { ctx, stored } = await this.dbService.run(async (trx) => ({
          ctx: await this.reader.loadIssueContext(trx, shipmentId),
          stored: (await this.repo.findById(trx, r.waybillId))?.senderSnapshot,
        }));
        const request = assembleWaybillRequest({
          shipmentId,
          recipientSnapshot: ctx.recipientSnapshot,
          lines: ctx.lines,
          config: this.config,
          entrancePassword: ctx.entrancePassword,
          profileSender: ctx.profileSender,
          storedSender: stored,
        });
        return { waybillId: r.waybillId, request };
      });

    // 재시도 시각 전이면 캐리어를 부르지 않고 현 상태를 그대로 돌려준다 — 한도가 아직 안 풀렸는데
    // 다시 부르면 같은 거절을 받아 전용 CAP 만 태운다. 배치 화면에는 pending + lastError 로 보인다.
    const current = await this.dbService.run((trx) => this.repo.findById(trx, waybillId));
    if (current && current.status === 'pending' && current.nextAttemptAt && current.nextAttemptAt > new Date()) {
      return current;
    }
    return this.machine.drive(waybillId, request);
  }

  // 원래 멱등 키를 잃은 호출자(다른 PC·저장소 삭제)가 멈춘 활성 행(pending/allocated)을 이어 간다.
  // 같은 키 replay 와 같은 일이다 — replay 도 저장된 행을 drive 로 다시 태운다. drive 는 CAS 전이라 겹쳐 돌아도
  // 이중 등록은 없다(이 성질은 같은 키로 두 탭이 동시에 부를 때도 이미 기대고 있다).
  /** 발급 전 보내는 분 미리보기. 출고 준비·상자 상세가 한진으로 발급할 때 찍힐 이름을 발급과 같은 판정으로 보여 준다 */
  async previewSenders(shipmentIds: readonly string[]): Promise<SenderPreview[]> {
    const configured = !!this.registry.get('HANJIN')?.isConfigured();
    const inputs = await this.dbService.run((trx) => this.reader.loadSenderPreviewInputs(trx, shipmentIds));
    return inputs.map((input) => senderPreviewOf(input, this.config, configured));
  }

  // 행이 지금 상자 내용과 다르면 이어 가는 순간 옛 주소로 등록된다 — 그때는 운영자에게 넘긴다(abandon 후 재발급).
  // 활성 행이 없으면 null — 호출자가 새로 발급한다. carrier HTTP 때문에 tx? 를 받지 않는다.
  async resumeActive(shipmentId: string, opts: IssueOpts): Promise<WaybillRow | null> {
    const gateway = this.registry.get(opts.carrier);
    if (!gateway || !gateway.isConfigured()) {
      throw new ConflictError(`${WAYBILL.ERROR.CARRIER_NOT_CONFIGURED}: ${opts.carrier}`);
    }

    const { ctx, active } = await this.dbService.run(async (trx) => {
      // 셀메이트가 이미 보낸 주문이면 멈춘 행도 다시 한진으로 보내지 않는다. 행은 그대로 두고 운영자가 정리한다
      await this.assertNotSellmateShipped(trx, shipmentId);
      return {
        ctx: await this.reader.loadIssueContext(trx, shipmentId),
        active: await this.reader.getActiveWaybill(trx, shipmentId),
      };
    });
    if (ctx.status !== 'planned') {
      throw new ConflictError(`${WAYBILL.ERROR.NOT_DISPATCHABLE}: shipment ${ctx.status}`);
    }
    if (ctx.manifestVersion !== opts.expectedManifestVersion) {
      throw new ConflictError(
        `${WAYBILL.ERROR.STALE_MANIFEST_VERSION}: ${ctx.manifestVersion} != ${opts.expectedManifestVersion}`,
      );
    }
    if (!active || (active.status !== 'pending' && active.status !== 'allocated')) {
      return active ?? null;
    }
    if (
      active.manifestVersion !== ctx.manifestVersion ||
      active.recipientHash !== this.reader.recipientHashOf(ctx.recipientSnapshot)
    ) {
      throw new ConflictError(`${WAYBILL.ERROR.NEEDS_REVIEW}: ${active.id}`);
    }
    if (active.status === 'pending' && active.nextAttemptAt && active.nextAttemptAt > new Date()) {
      return active;
    }
    const request = assembleWaybillRequest({
      shipmentId,
      recipientSnapshot: ctx.recipientSnapshot,
      lines: ctx.lines,
      config: this.config,
      entrancePassword: ctx.entrancePassword,
      profileSender: ctx.profileSender,
      storedSender: active.senderSnapshot,
    });
    return this.machine.drive(active.id, request);
  }

  // 교착된 발급(pending/allocated)을 운영자가 강제 종료해 활성 슬롯을 푼다(#914 문제 2).
  // 이게 없으면 `WAYBILL_ABANDON_NOT_ALLOWED` 메시지가 «존재하지 않는 기능»을 가리킨다.
  // allocated 를 버리면 한진에 채번된 wblNo 하나가 미사용으로 남는다 — 그래서 사유를 필수로 받아 남긴다.
  // 외부 I/O 가 없어 호출자 tx 에 합류할 수 있다.
  async abandon(
    waybillId: string,
    dto: { reason: string },
    idempotencyKey: string,
    actor: Actor,
    tx?: DbTx,
  ): Promise<WaybillRow> {
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestError(`${WAYBILL.ERROR.ABANDON_NOT_ALLOWED}: reason required`);
    return this.commands.execute<WaybillRow>(
      {
        commandType: 'shipment.waybill.abandon',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, waybillId, reason },
      },
      async (trx) => {
        const wb = await this.repo.findById(trx, waybillId);
        if (!wb) throw new NotFoundError(`${WAYBILL.ERROR.NOT_FOUND}: ${waybillId}`);
        if (wb.status !== 'pending' && wb.status !== 'allocated') {
          throw new ConflictError(`${WAYBILL.ERROR.ABANDON_NOT_ALLOWED}: ${waybillId} is ${wb.status}`);
        }
        // allocated 는 등록 응답만 잃었을 수 있다. 출고(S)는 한진이 주문번호 중복을 보지 않아, 버리고 새로 받으면
        // 같은 상자의 주문이 한진에 둘 남는다. 이어 갈 수 있는 행(상자 계획 확정·내용 그대로)은 같은 번호로 이어 가게 한다.
        if (wb.status === 'allocated' && (await this.canResumeAllocated(trx, wb))) {
          throw new ConflictError(
            `${WAYBILL.ERROR.ABANDON_NOT_ALLOWED}: ${waybillId} is allocated and resumes with the same number`,
          );
        }
        const ok = await this.repo.casToAbandoned(trx, waybillId, wb.status, `abandoned by operator: ${reason}`);
        if (!ok) throw new ConflictError(`${WAYBILL.ERROR.ABANDON_NOT_ALLOWED}: ${waybillId} changed concurrently`);
        const row = await this.repo.findById(trx, waybillId);
        // 방금 같은 트랜잭션에서 CAS 에 성공했고 waybills 에 hard-delete 경로가 없으므로 undefined 일 수 없다.
        return { response: row as WaybillRow, resourceType: 'waybill', resourceId: waybillId };
      },
      tx,
    );
  }

  // 배치 발급(§10): 버전 인자 없음 — shipment 별 CURRENT manifestVersion 을 그때그때 읽어 issueForShipment 에
  // 넘긴다(입력 시점 버전을 배치가 미리 고정하지 않음). WAYBILL.BATCH_CONCURRENCY bounded 병렬 워커 풀 +
  // BATCH_TIME_BUDGET_MS 시간예산: 데드라인을 넘긴 미착수 shipment 는 조기반환하되 status:'pending',
  // reason:'time-budget-exceeded' 로 기록한다(silent truncation 금지 — 입력 shipmentId 전부가 출력에 나타나야 함).
  // 개별 shipment 실패는 catch 로 흡수해 나머지 배치 진행을 막지 않는다. 반환 순서 = 입력 shipmentIds 순서.
  async issueBatch(
    shipmentIds: string[],
    opts: { carrier: CarrierCode },
    idempotencyKey: string,
    actor: Actor,
  ): Promise<BatchResultItem[]> {
    const deadline = Date.now() + WAYBILL.BATCH_TIME_BUDGET_MS;
    const results = new Map<string, BatchResultItem>();
    const queue = [...shipmentIds];

    const runOne = async (shipmentId: string): Promise<void> => {
      if (Date.now() >= deadline) {
        results.set(shipmentId, {
          shipmentId,
          status: 'pending',
          trackingNo: null,
          reason: 'time-budget-exceeded',
          nextAttemptAt: null,
        });
        return;
      }
      try {
        const ctx = await this.dbService.run((trx) => this.reader.loadIssueContext(trx, shipmentId));
        const wb = await this.issueForShipment(
          shipmentId,
          { carrier: opts.carrier, expectedManifestVersion: ctx.manifestVersion },
          `${idempotencyKey}:${shipmentId}`,
          actor,
        );
        results.set(shipmentId, {
          shipmentId,
          status: wb.status,
          trackingNo: wb.trackingNo,
          reason: wb.lastError,
          nextAttemptAt: wb.nextAttemptAt ? wb.nextAttemptAt.toISOString() : null,
        });
      } catch (e) {
        results.set(shipmentId, {
          shipmentId,
          status: 'failed',
          trackingNo: null,
          reason: e instanceof Error ? e.message : String(e),
          nextAttemptAt: null,
        });
      }
    };

    // bounded 병렬 워커 풀: 공유 큐를 각 워커가 shift() 로 소진. 큐가 비면 워커 종료.
    const workerCount = Math.min(WAYBILL.BATCH_CONCURRENCY, queue.length);
    const workers = Array.from({ length: workerCount }, async () => {
      for (;;) {
        const next = queue.shift();
        if (next === undefined) return;
        await runOne(next);
      }
    });
    await Promise.all(workers);

    // 방어적 처리: 워커 풀은 정상적으로 큐를 완전히 소진하므로 여기 도달할 항목은 없어야 하지만,
    // 예기치 못한 워커 조기종료로 큐에 미착수건이 남는 경우에도 silent truncation 을 방지한다.
    for (const id of queue) {
      results.set(id, {
        shipmentId: id,
        status: 'pending',
        trackingNo: null,
        reason: 'time-budget-exceeded',
        nextAttemptAt: null,
      });
    }
    return shipmentIds.map(
      (id) =>
        results.get(id) ?? {
          shipmentId: id,
          status: 'pending',
          trackingNo: null,
          reason: 'not-processed',
          nextAttemptAt: null,
        },
    );
  }

  // 수기(오프라인) 운송장 등록: 외부 캐리어 호출 없음, 즉시 registered. tx? 를 받는다 — 외부 I/O 가 없어
  // 호출자 tx 안에 자연스럽게 합류할 수 있다(issueForShipment 와의 차이점).
  // 계승: assertRecipientComplete(parseRecipient)는 적용, assertProfileComplete(goodsflow carrierAccountRef)는
  // 적용하지 않는다 — manual 은 캐리어 API 를 쓰지 않으므로 그 계정 완비 여부와 무관하다.
  async registerManual(
    shipmentId: string,
    dto: { carrier: CarrierCode; trackingNo: string; expectedManifestVersion: number; reason?: string },
    idempotencyKey: string,
    actor: Actor,
    tx?: DbTx,
  ): Promise<WaybillRow> {
    const trackingNo = dto.trackingNo.trim();
    if (!trackingNo) throw new BadRequestError(`${WAYBILL.ERROR.NOT_DISPATCHABLE}: trackingNo required`);
    return this.commands.execute<WaybillRow>(
      {
        commandType: 'shipment.waybill.register-manual',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, ...dto },
      },
      async (trx) => {
        // 송장 무효화 뒤 draft 로 내리는 정리(returnIdleToDraft)와 겹치지 않게 상자부터 잠근다
        await trx
          .select({ id: inventoryTables.shipments.id })
          .from(inventoryTables.shipments)
          .where(eq(inventoryTables.shipments.id, shipmentId))
          .for('update');
        const ctx = await this.reader.loadIssueContext(trx, shipmentId);
        if (ctx.status !== 'planned') {
          throw new ConflictError(`${WAYBILL.ERROR.NOT_DISPATCHABLE}: shipment ${ctx.status}`);
        }
        if (ctx.manifestVersion !== dto.expectedManifestVersion) {
          throw new ConflictError(
            `${WAYBILL.ERROR.STALE_MANIFEST_VERSION}: ${ctx.manifestVersion} != ${dto.expectedManifestVersion}`,
          );
        }
        parseRecipient(ctx.recipientSnapshot); // WAYBILL_RECIPIENT_INCOMPLETE 던짐(반환값은 사용하지 않음)
        await this.assertNotSellmateShipped(trx, shipmentId);
        if (await this.reader.isSellmateTrackingNo(trx, trackingNo)) {
          throw new ConflictError(`${WAYBILL.ERROR.TRACKING_EXISTS}: ${trackingNo}`);
        }
        if (await this.reader.getActiveWaybill(trx, shipmentId)) {
          throw new ConflictError(`${WAYBILL.ERROR.ACTIVE_EXISTS}: ${shipmentId}`);
        }
        let row: WaybillRow;
        try {
          row = await this.repo.insertManualRegistered(trx, {
            shipmentId,
            carrier: dto.carrier,
            trackingNo,
            manifestVersion: ctx.manifestVersion,
            recipientHash: this.reader.recipientHashOf(ctx.recipientSnapshot),
          });
        } catch (e) {
          if (isUniqueViolation(e)) throw new ConflictError(`${WAYBILL.ERROR.TRACKING_EXISTS}: ${trackingNo}`);
          throw e;
        }
        return { response: row, resourceType: 'waybill', resourceId: row.id };
      },
      tx,
    );
  }

  async requestWithdrawalVoid(shipmentId: string, workItemId: string, actorId: string, tx?: DbTx): Promise<void> {
    await this.dbService.run((trx) => this.repo.requestWithdrawalVoid(trx, shipmentId, workItemId, actorId), tx);
  }

  async findWithdrawalVoid(workItemId: string, tx?: DbTx) {
    return this.dbService.run((trx) => this.repo.findWithdrawalVoid(trx, workItemId), tx);
  }

  // 발송 전 로컬 취소. 외부 캐리어 호출 없음 — used(이미 사용) 또는 shipment 가 발송 이후 상태면 거부.
  // 순서 중요: used/발송이후 체크가 !== 'registered' 체크보다 먼저 — used 는 ALREADY_DISPATCHED 로 보고해야 하고
  // NOT_VOIDABLE 로 뭉뚱그리면 안 된다(브리프 명시).
  async void(
    waybillId: string,
    dto: { reason: string },
    idempotencyKey: string,
    actor: Actor,
    tx?: DbTx,
    record?: WaybillOperationRecord,
  ): Promise<WaybillRow> {
    return this.commands.execute<WaybillRow>(
      {
        commandType: 'shipment.waybill.void',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, waybillId, ...dto, ...(record ? { record } : {}) },
      },
      async (trx, _commandRequestId, requestHash) => {
        const wb = await this.repo.findById(trx, waybillId);
        if (!wb) throw new NotFoundError(`${WAYBILL.ERROR.NOT_FOUND}: ${waybillId}`);
        const [shipment] = await trx
          .select({
            status: inventoryTables.shipments.status,
            manifestVersion: inventoryTables.shipments.manifestVersion,
          })
          .from(inventoryTables.shipments)
          .where(eq(inventoryTables.shipments.id, wb.shipmentId))
          .limit(1);
        if (wb.status === 'used' || (shipment && ['shipped', 'in_transit', 'delivered'].includes(shipment.status))) {
          throw new ConflictError(`${WAYBILL.ERROR.ALREADY_DISPATCHED}: ${waybillId}`);
        }
        if (wb.status !== 'registered') {
          throw new ConflictError(`${WAYBILL.ERROR.NOT_VOIDABLE}: ${waybillId} is ${wb.status}`);
        }
        // 상자 행을 참조하는 기록을 송장 CAS 보다 먼저 쓴다 — 다른 경로처럼 상자 → 송장 순으로 잠근다.
        if (record && shipment) {
          await this.recordOperation(trx, {
            record,
            shipmentId: wb.shipmentId,
            manifestVersion: shipment.manifestVersion,
            waybill: { id: wb.id, trackingNo: wb.trackingNo },
            actor,
            idempotencyKey,
            requestHash,
          });
        }
        const ok = await this.repo.casToVoided(trx, waybillId, new Date());
        if (!ok) throw new ConflictError(`${WAYBILL.ERROR.NOT_VOIDABLE}: ${waybillId} changed concurrently`);
        const row = await this.repo.findById(trx, waybillId);
        // waybills 는 hard-delete 경로가 없다 — 방금 CAS 로 성공적으로 voided 처리한 같은 트랜잭션 안에서
        // 재조회이므로 undefined 일 수 없다. findById 시그니처가 넓어(단건 조회 재사용) 여기서만 좁힌다.
        return { response: row as WaybillRow, resourceType: 'waybill', resourceId: waybillId };
      },
      tx,
    );
  }

  // resumeActive 가 같은 번호로 다시 몰 수 있는 allocated 인가 — 택배사 설정·상자 계획 확정·내용과 받는 분이 그대로.
  private async canResumeAllocated(trx: DbTx, wb: WaybillRow): Promise<boolean> {
    const carrier = carrierEnum.enumValues.find((c) => c === wb.carrier);
    if (!carrier || !this.registry.get(carrier)?.isConfigured()) return false;
    const ctx = await this.reader.loadIssueContext(trx, wb.shipmentId);

    return (
      ctx.status === 'planned' &&
      wb.manifestVersion === ctx.manifestVersion &&
      wb.recipientHash === this.reader.recipientHashOf(ctx.recipientSnapshot)
    );
  }

  private async recordOperation(
    trx: DbTx,
    input: {
      record: WaybillOperationRecord;
      shipmentId: string;
      manifestVersion: number;
      waybill: { id: string; trackingNo: string | null };
      actor: Actor;
      idempotencyKey: string;
      requestHash: string;
    },
  ): Promise<void> {
    const { record } = input;
    const resolved = resolveOperationReason(record.type, {
      reason: record.reason,
      reasonCode: record.reasonCode,
      requestChannel: record.requestChannel,
    });
    const [operation] = await trx
      .insert(inventoryTables.shipmentOperations)
      .values({
        type: record.type,
        status: 'completed',
        operatorId: input.actor.id,
        reason: resolved.reason,
        reasonCode: resolved.reasonCode,
        requestChannel: resolved.requestChannel,
        note: record.note?.trim() || null,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        afterManifestSnapshot: { voidedWaybill: input.waybill },
        completedAt: new Date(),
      })
      .returning({ id: inventoryTables.shipmentOperations.id });
    await trx.insert(inventoryTables.shipmentOperationMembers).values({
      operationId: operation.id,
      shipmentId: input.shipmentId,
      role: 'source',
      beforeManifestVersion: input.manifestVersion,
      afterManifestVersion: input.manifestVersion,
    });
  }

  // recall 전용: 발송된(used) 운송장을 voided 로 되돌린다. 일반 void 의 WAYBILL_ALREADY_DISPATCHED
  // strict 가드를 recall 스코프에서만 우회한다(spec §9.1·§12.2). tx-local — carrier HTTP 없음.
  async voidForRecall(
    shipmentId: string,
    dto: { reason: string },
    idempotencyKey: string,
    actor: Actor,
    tx?: DbTx,
  ): Promise<WaybillRow> {
    return this.commands.execute<WaybillRow>(
      {
        commandType: 'shipment.waybill.void-for-recall',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, ...dto },
      },
      async (trx) => {
        const active = await this.reader.getActiveWaybill(trx, shipmentId);
        if (!active) throw new NotFoundError(`${WAYBILL.ERROR.NOT_FOUND}: ${shipmentId}`);
        const affected = await this.repo.casUsedToVoided(trx, shipmentId, new Date());
        if (affected !== 1) {
          throw new ConflictError(
            `${WAYBILL.ERROR.NOT_DISPATCHABLE}: voidForRecall affected ${affected} rows for ${shipmentId}`,
          );
        }
        // 방금 voided 로 CAS 한 행은 getActiveWaybill(TERMINAL 제외)에 안 잡히므로 id 로 직접 재조회.
        // void 와 달리 여기서는 undefined 를 throw 로 먼저 좁히므로(위 라인) as WaybillRow 캐스팅이 불필요
        // (@typescript-eslint/no-unnecessary-type-assertion) — narrowing 된 voided 를 그대로 반환한다.
        const voided = await this.repo.findById(trx, active.id);
        if (!voided) throw new Error(`voidForRecall: waybill ${active.id} vanished after CAS`);
        return { response: voided, resourceType: 'waybill', resourceId: active.id };
      },
      tx,
    );
  }

  // 활성 waybill 을 void 후 새로 발급(§11) — 원자적 한 커맨드처럼 호출자에게 노출.
  // carrier I/O 포함(issueForShipment 경유) → tx? 를 받지 않는다.
  async reissue(
    shipmentId: string,
    opts: IssueOpts,
    idempotencyKey: string,
    actor: Actor,
    reason?: Omit<WaybillOperationRecord, 'type'>,
  ): Promise<WaybillRow> {
    const active = await this.dbService.run((trx) => this.reader.getActiveWaybill(trx, shipmentId));
    if (active && active.status === 'registered') {
      await this.void(active.id, { reason: 'reissue' }, `${idempotencyKey}:void`, actor, undefined, {
        type: 'waybill_reissue',
        ...(reason ?? { reason: REISSUE_DEFAULT_REASON }),
      });
    } else if (active && active.status === 'used') {
      // 이미 발송에 쓰인 waybill 은 void 불가 대상과 동일하게 ALREADY_DISPATCHED — ABANDON_NOT_ALLOWED 로
      // 뭉뚱그리면 안 된다(§11, void 의 순서 원칙과 동일한 이유. 최종리뷰 하드닝 #3).
      throw new ConflictError(`${WAYBILL.ERROR.ALREADY_DISPATCHED}: active waybill ${active.id} is used`);
    } else if (active) {
      // pending/allocated 교착 상태의 waybill 은 운영자 전용 abandon 경로로만 해제(§11) — reissue 로 우회 금지.
      throw new ConflictError(
        `${WAYBILL.ERROR.ABANDON_NOT_ALLOWED}: active waybill is ${active.status}; operator abandon required before reissue`,
      );
    }
    return this.issueForShipment(shipmentId, opts, `${idempotencyKey}:issue`, actor);
  }

  // 플랜 3(dispatch) 진입점: 활성 waybill 이 있고 registered/used 이며 carrier+trackingNo 가 채워져 있고
  // 현재 shipment 의 manifestVersion/recipientHash 와 일치해야 통과. externalServiceId 요구는 의도적으로 없음
  // (한진에는 그런 provider service id 개념이 없다 — carrier/manual 두 source 모두 동일 기준으로 통일, §9.1).
  // 공유 잠금을 쥔 채 판정한다 — 셀메이트 송장 적용(배타)이 이 판정과 그 뒤 insert 사이에 끼어들지 못한다
  private async assertNotSellmateShipped(trx: DbTx, shipmentId: string): Promise<void> {
    if (await this.reader.isSellmateShippedBox(trx, shipmentId)) {
      throw new ConflictError(`${WAYBILL.ERROR.EXTERNAL_SHIPPED}: ${shipmentId}`);
    }
  }

  async assertDispatchable(shipmentId: string, tx?: DbTx): Promise<WaybillRow> {
    return this.dbService.run(async (trx) => {
      const [shipment] = await trx
        .select({
          id: inventoryTables.shipments.id,
          warehouseId: inventoryTables.shipments.warehouseId,
          manifestVersion: inventoryTables.shipments.manifestVersion,
          recipientSnapshot: inventoryTables.shipments.recipientSnapshot,
        })
        .from(inventoryTables.shipments)
        .where(eq(inventoryTables.shipments.id, shipmentId))
        .limit(1);
      if (!shipment) throw new NotFoundError(`${WAYBILL.ERROR.SHIPMENT_NOT_FOUND}: ${shipmentId}`);
      warehouseIdOf(shipment);
      const wb = await this.reader.getActiveWaybill(trx, shipmentId);
      if (!wb || !WAYBILL_DISPATCHABLE_STATUSES.some((s) => s === wb.status)) {
        throw new ConflictError(
          `${WAYBILL.ERROR.NOT_DISPATCHABLE}: shipment ${shipmentId} needs one registered waybill`,
        );
      }
      if (!wb.carrier || !wb.trackingNo?.trim()) {
        throw new ConflictError(`${WAYBILL.ERROR.NOT_DISPATCHABLE}: waybill missing carrier or tracking number`);
      }
      if (
        wb.manifestVersion !== shipment.manifestVersion ||
        wb.recipientHash !== this.reader.recipientHashOf(shipment.recipientSnapshot)
      ) {
        throw new ConflictError(`${WAYBILL.ERROR.STALE}: waybill does not match shipment manifest/recipient`);
      }
      return wb;
    }, tx);
  }

  // registered/used → used. casToUsed(Task 4) 의 WHERE 가 {registered, used} 를 모두 매칭하므로
  // used→used 재호출도 count 1 로 통과(멱등). 매칭 0행(활성 waybill 없음/이미 종료)이면 엄격하게 예외.
  //
  // 중요(seam, 최종리뷰 하드닝 #1): markUsed 는 manifest/recipient staleness 를 재검증하지 않는다 —
  // 그 검증은 assertDispatchable 의 책임이다. 호출자(플랜 3 dispatch)는 반드시 같은 트랜잭션 안에서
  // assertDispatchable(shipmentId, tx) 를 먼저 호출한 직후 markUsed(shipmentId, tx) 를 호출해야 한다.
  // 이 순서를 어기면(assertDispatchable 없이 markUsed 만 호출) stale waybill 이 그대로 used 처리될 수 있다.
  async markUsed(shipmentId: string, tx?: DbTx): Promise<void> {
    await this.dbService.run(async (trx) => {
      const affected = await this.repo.casToUsed(trx, shipmentId);
      if (affected !== 1) {
        throw new ConflictError(
          `${WAYBILL.ERROR.NOT_DISPATCHABLE}: markUsed affected ${affected} rows for ${shipmentId}`,
        );
      }
    }, tx);
  }

  async getActiveWaybill(shipmentId: string, tx?: DbTx): Promise<WaybillRow | null> {
    const wb = await this.dbService.run((trx) => this.reader.getActiveWaybill(trx, shipmentId), tx);
    return wb ?? null;
  }

  // 송장을 잃고 배치에도 없는 planned 상자는 계획부터 다시 해야 한다 — 이어서 처리에 남기지 않고 출고 가능으로 돌린다
  // voidedAt 보다 뒤에 다시 계획된 상자는 건드리지 않는다 — 같은 무효화 명령이 재생돼도 새 계획을 되돌리지 않게
  async returnIdleToDraft(shipmentId: string, voidedAt: Date, tx?: DbTx): Promise<boolean> {
    return this.dbService.run(async (trx) => {
      const [shipment] = await trx
        .select({
          status: inventoryTables.shipments.status,
          manifestVersion: inventoryTables.shipments.manifestVersion,
          plannedAt: inventoryTables.shipments.plannedAt,
        })
        .from(inventoryTables.shipments)
        .where(eq(inventoryTables.shipments.id, shipmentId))
        .limit(1)
        .for('update');

      if (
        shipment?.status !== 'planned' ||
        (shipment.plannedAt && shipment.plannedAt > voidedAt) ||
        (await this.reader.getActiveWaybill(trx, shipmentId))
      ) {
        return false;
      }

      const [workItem] = await trx
        .select({ id: inventoryTables.outboundBatchWorkItems.id })
        .from(inventoryTables.outboundBatchWorkItems)
        .where(
          and(
            eq(inventoryTables.outboundBatchWorkItems.shipmentId, shipmentId),
            inArray(inventoryTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
          ),
        )
        .limit(1);

      if (workItem) {
        return false;
      }

      const drafted = await transitionShipments(trx, {
        shipmentIds: [shipmentId],
        from: ['planned'],
        to: 'draft',
        expect: { manifestVersion: shipment.manifestVersion },
        stale: 'ignore',
      });
      if (drafted.length === 0) return false;

      // 고정분이던 줄이 수요 줄로 돌아왔다 — 제 순서대로 다시 받는다(앞선 주문이 기다리면 내준다)
      await this.allocationSettler.settle(
        await readShipmentStockKeys(trx, shipmentId),
        { kind: 'shipment', operation: 'return-to-draft', shipmentId },
        trx,
      );
      return true;
    }, tx);
  }
}

// drizzle-orm 0.44.x 는 driver 에러를 DrizzleQueryError 로 감싼다 — 실제 postgres.js PostgresError(code,
// constraint_name)는 최상위가 아니라 `.cause` 체인에 있다(Task 1 의 waybill.constraints.integration.spec.ts
// expectConstraintViolation 과 동일 이슈). 최상위 `.code` 만 보면 여기서 잡히지 않고 500 으로 새어나간다 —
// 최대 5단계까지 `.cause` 를 따라 내려가며 unique_violation(23505) 을 찾는다.
function isUniqueViolation(e: unknown): boolean {
  let current: unknown = e;
  for (let depth = 0; current != null && depth < 5; depth += 1) {
    const row = current as { code?: string; cause?: unknown };
    if (row.code === '23505') return true;
    current = row.cause;
  }
  return false;
}

/**
 * 「이 활성 행은 일시적 거절로 멈춰 선 것이고, 같은 내용으로 다시 태워도 되는가」.
 *
 * - `transientAttempts > 0` 를 요구한다 — 방금 다른 요청이 만들어 «진행 중»인 pending 행을
 *   두 번 태우지 않기 위해서다. 일시적 거절을 한 번이라도 겪은 행만 재구동 대상이다.
 * - manifestVersion·recipientHash 가 둘 다 같아야 한다. 수하인만 바뀌면 manifestVersion 은 그대로일
 *   수 있어 버전 비교만으로는 «주소가 바뀐 상자»를 옛 내용으로 발급하게 된다.
 *   달라졌으면 운영자가 abandon 후 재발급하는 게 맞다.
 */
export function isRetryableTransientRow(row: WaybillRow, manifestVersion: number, recipientHash: string): boolean {
  return (
    row.status === 'pending' &&
    row.transientAttempts > 0 &&
    row.manifestVersion === manifestVersion &&
    row.recipientHash === recipientHash
  );
}
