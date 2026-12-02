import { Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { AllocationTierResultDto, ChangeAllocationTierDto } from '../dto/allocation-tier.dto';
import { ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { FulfillmentWorkflowGate } from '../services/fulfillment-workflow-gate.service';
import { resolveOperationReason, ResolvedOperationReason } from '../shipment/shipment-operation-reasons';
import type { AllocationTier } from '../stock-allocation/allocate';
import { WidenLocks, withAllocationLocks } from '../stock-allocation/allocation-locks';
import { SettledLine, StockAllocationSettler } from '../stock-allocation/allocation-settler';
import { AllocationTierBlockedError, AllocationTierPreviewStaleError } from './allocation-tier.errors';
import { AllocationTierReader, TierChangeFrame } from './allocation-tier.reader';

const COMMAND_TYPE = 'allocation.tier_change';

const keysText = (frame: TierChangeFrame) => frame.keys.map((key) => `${key.warehouseId}:${key.skuId}`).join(',');

/** 잠가야 할 출고주문 항목 — 순위를 쓸 항목과, 배정이 바뀔 줄의 항목. 정렬·중복 없음 */
function itemsToLock(frame: TierChangeFrame): string[] {
  const ids = frame.targets.map((target) => target.id);
  for (const box of frame.preview.boxes) {
    for (const line of box.lines) {
      const itemId = frame.itemByLine.get(line.lineId);
      if (!itemId) throw new Error(`tier change preview line ${line.lineId} is not a demand line of its keys`);
      ids.push(itemId);
    }
  }
  return [...new Set(ids)].sort();
}

function lineEffectsText(lines: ReadonlyArray<{ lineId: string; fromQty: number; toQty: number }>): string {
  return lines
    .map((line) => `${line.lineId}:${line.fromQty}->${line.toQty}`)
    .sort()
    .join(',');
}

/**
 * 순위 명령 — 출고주문 항목의 재고 배정 순위를 바꾸고 그 (창고, SKU)를 맞춘다 (설계 §7).
 * `allocation_tier` 를 쓰는 **유일한 파일**이다(`allocation-wiring.guard.spec.ts` 규칙 4) — 순위를 바꾸고 맞추지 않는 길이 없게.
 *
 * 한 트랜잭션에서:
 *  1) 대상 항목을 풀고 잠금 없이 계산해, 잠글 상자 묶음(순위를 쓸 항목 + 배정이 바뀔 줄의 항목)을 어림한다
 *  2) `withAllocationLocks` 아래 — 대상 항목은 그 상자 묶음에 들어 출고주문 항목 → 상자 → 줄 → 예약 행 순서로 잠긴다 —
 *     에서 다시 읽고 다시 계산한다. 넘긴 주문·입점사 항목이면 409 `ALLOCATION_TIER_BLOCKED`, 토큰이 다르면
 *     409 `ALLOCATION_TIER_PREVIEW_STALE`, 잠근 항목 밖이 바뀌어야 하면 넓혀 다시 한다
 *  3) 같은 잠금을 쥔 채 기록·순위를 쓰고 `settleLocked` 로 맞춘다 — 확인한 계산과 맞춘 결과 사이에 틈이 없다.
 *     맞춘 결과가 다시 계산한 미리보기와 다르면 `Error`(500): 미리보기와 적용이 다른 코드가 됐다는 뜻이다
 *  4) 맞춘 줄을 `_effects` 에, 감사 기록을 남긴다
 * 대상 항목이 모두 이미 그 순위면 기록도 맞추기도 없이 `changeId: null` 로 답한다.
 */
@Injectable()
export class AllocationTierManager {
  constructor(
    private readonly commands: FulfillmentCommandService,
    private readonly settler: StockAllocationSettler,
    private readonly reader: AllocationTierReader,
    private readonly audit: AuditService,
    private readonly workflowGate: FulfillmentWorkflowGate,
  ) {}

  async change(
    dto: ChangeAllocationTierDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<AllocationTierResultDto> {
    this.workflowGate.assertV2MutationAllowed(COMMAND_TYPE);
    const reason = resolveOperationReason('allocation_tier', dto);
    return this.commands.execute(
      { commandType: COMMAND_TYPE, idempotencyKey, canonicalRequest: { actorId: actor.id, ...dto } },
      async (trx) => {
        const itemIds = await this.reader.loadTargetIds(trx, dto);
        const seen = await this.reader.frame(trx, itemIds, dto.tier);
        this.assertNotBlocked(seen);
        if (seen.requests.length === 0) {
          const response: AllocationTierResultDto = { changeId: null, changedItems: 0, gains: [], losses: [] };
          return dto.fulfillmentOrderId
            ? { response, resourceType: 'fulfillment_order', resourceId: dto.fulfillmentOrderId }
            : { response, resourceType: 'fulfillment_order_item', resourceId: itemIds[0] };
        }
        const applied = await withAllocationLocks(
          trx,
          seen.keys,
          () => Promise.resolve(itemsToLock(seen)),
          async (lockedItemIds, savepoint) => {
            // 대상 항목이 바뀌었으면(새 항목이 붙었으면) 그 항목은 잠근 묶음 밖일 수 있다 — 낡은 미리보기다
            const ids = await this.reader.loadTargetIds(savepoint, dto);
            if (ids.join(',') !== itemIds.join(',')) throw new AllocationTierPreviewStaleError();
            const frame = await this.reader.frame(savepoint, ids, dto.tier);
            this.assertNotBlocked(frame);
            // 맞출 키가 바뀌었으면 잡은 (SKU, 창고) 잠금이 그 키를 덮지 못한다 — 토큰과 함께 낡은 미리보기다
            if (frame.token !== dto.previewToken || keysText(frame) !== keysText(seen)) {
              throw new AllocationTierPreviewStaleError();
            }
            const outside = itemsToLock(frame).filter((id) => !lockedItemIds.has(id));
            if (outside.length > 0) throw new WidenLocks(outside);

            const changeId = await this.record(savepoint, frame, dto, reason, idempotencyKey, actor);
            await this.writeTiers(savepoint, frame);
            const settled = await this.settler.settleLocked(
              frame.keys,
              { kind: 'tier-change', changeId },
              lockedItemIds,
              savepoint,
            );
            this.assertSettledAsPreviewed(frame, settled.changed);
            await this.recordEffects(savepoint, changeId, settled.changed);
            return { changeId, frame };
          },
        );

        const described = await this.reader.describe(trx, applied.frame);
        const items = applied.frame.requests.map((request) => ({
          fulfillmentOrderItemId: request.fulfillmentOrderItemId,
          fromTier: this.tierOf(applied.frame, request.fulfillmentOrderItemId),
          toTier: request.tier,
        }));
        await this.audit.logUserActionRequired(
          COMMAND_TYPE,
          'fulfillment',
          `${COMMAND_TYPE} ${applied.changeId}`,
          { userId: actor.id },
          {
            changeId: applied.changeId,
            reason: reason.reason,
            items,
            gains: described.gains,
            losses: described.losses,
          },
          trx,
        );
        const response: AllocationTierResultDto = {
          changeId: applied.changeId,
          changedItems: items.length,
          gains: described.gains,
          losses: described.losses,
        };
        return { response, resourceType: 'allocation_tier_change', resourceId: applied.changeId };
      },
      tx,
    );
  }

  private assertNotBlocked(frame: TierChangeFrame): void {
    const excluded = frame.targets.filter((target) => target.excludedPreviousTier !== null);
    if (excluded.length > 0) {
      throw new AllocationTierBlockedError(
        'allocation_excluded',
        excluded.map((target) => target.id),
      );
    }

    const [first] = frame.preview.rejected;
    if (!first) return;
    const reason = frame.preview.rejected.some((entry) => entry.reason === 'handed_over')
      ? 'handed_over'
      : first.reason;
    throw new AllocationTierBlockedError(
      reason,
      frame.preview.rejected.map((entry) => entry.fulfillmentOrderItemId),
    );
  }

  private assertSettledAsPreviewed(frame: TierChangeFrame, changed: readonly SettledLine[]): void {
    const previewed = lineEffectsText(frame.preview.boxes.flatMap((box) => box.lines));
    const settled = lineEffectsText(changed);
    if (previewed !== settled) {
      throw new Error(
        `allocation tier change settled differently from its preview under the same locks — ` +
          `previewed [${previewed}], settled [${settled}]`,
      );
    }
  }

  private tierOf(frame: TierChangeFrame, itemId: string): AllocationTier {
    const target = frame.targets.find((entry) => entry.id === itemId);
    if (!target) throw new Error(`tier change request item ${itemId} is not a target`);
    return target.tier;
  }

  private async record(
    trx: DbTx,
    frame: TierChangeFrame,
    dto: ChangeAllocationTierDto,
    reason: ResolvedOperationReason,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
  ): Promise<string> {
    const [change] = await trx
      .insert(wmsTables.allocationTierChanges)
      .values({
        actorId: actor.id,
        reason: reason.reason,
        reasonCode: reason.reasonCode,
        requestChannel: reason.requestChannel,
        csCaseId: dto.csCaseId ?? null,
        note: dto.note ?? null,
        idempotencyKey,
        previewToken: frame.token,
      })
      .returning({ id: wmsTables.allocationTierChanges.id });
    await trx.insert(wmsTables.allocationTierChangeItems).values(
      frame.requests.map((request) => ({
        changeId: change.id,
        fulfillmentOrderItemId: request.fulfillmentOrderItemId,
        fromTier: this.tierOf(frame, request.fulfillmentOrderItemId),
        toTier: request.tier,
      })),
    );
    return change.id;
  }

  /** 순위를 쓴다 — 항목 행은 상자 묶음 잠금으로 이미 잠겨 있다 */
  private async writeTiers(trx: DbTx, frame: TierChangeFrame): Promise<void> {
    const itemIds = frame.requests.map((request) => request.fulfillmentOrderItemId);
    await trx
      .update(wmsTables.fulfillmentOrderItems)
      .set({ allocationTier: frame.tier, updatedAt: new Date() })
      .where(inArray(wmsTables.fulfillmentOrderItems.id, itemIds));
  }

  private async recordEffects(trx: DbTx, changeId: string, changed: readonly SettledLine[]): Promise<void> {
    if (changed.length === 0) return;
    await trx.insert(wmsTables.allocationTierChangeEffects).values(
      changed.map((line) => ({
        changeId,
        shipmentLineId: line.lineId,
        shipmentId: line.shipmentId,
        skuId: line.skuId,
        warehouseId: line.warehouseId,
        fromQty: line.fromQty,
        toQty: line.toQty,
      })),
    );
  }
}
