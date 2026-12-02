import { createHash } from 'crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { AllocationTierManager } from '../allocation-tier/allocation-tier.manager';
import { AllocationTierReader } from '../allocation-tier/allocation-tier.reader';
import { ShipmentCommandReasonDto, ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { FulfillmentCommandService } from '../services/fulfillment-command.service';
import { FulfillmentWorkflowGate } from '../services/fulfillment-workflow-gate.service';
import type { AllocationTier } from '../stock-allocation/allocate';
import { assertStockHoldScope, loadStockHoldScope, lockStockHoldScope } from './stock-hold-scope';

export interface AllocationExclusionResult {
  shipmentId: string;
  changedItems: number;
}

const ITEM = wmsTables.fulfillmentOrderItems;
const RESTORE_ORDER: readonly AllocationTier[] = ['priority', 'normal', 'low'];

function childKey(parent: string, action: string): string {
  return createHash('sha256').update(`stock-hold:${action}:${parent}`).digest('hex');
}

/** 기존 순위 명령의 잠금·토큰·맞추기를 재사용한다. 이 파일은 배정 등급과 예약 행을 직접 쓰지 않는다. */
@Injectable()
export class AllocationExclusionManager {
  constructor(
    private readonly commands: FulfillmentCommandService,
    private readonly tiers: AllocationTierManager,
    private readonly tierReader: AllocationTierReader,
    private readonly audit: AuditService,
    private readonly workflowGate: FulfillmentWorkflowGate,
  ) {}

  exclude(
    shipmentId: string,
    dto: ShipmentCommandReasonDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<AllocationExclusionResult> {
    this.workflowGate.assertV2MutationAllowed('shipment.allocation_exclude');
    if (!dto.reason.trim()) throw new BadRequestException('사유를 입력해 주세요');
    return this.commands.execute(
      {
        commandType: 'shipment.allocation_exclude',
        idempotencyKey,
        canonicalRequest: { shipmentId, actorId: actor.id, ...dto },
      },
      async (trx) => {
        const scope = await lockStockHoldScope(trx, shipmentId);
        const itemIds = await this.tierReader.loadTargetIds(trx, { fulfillmentOrderItemIds: scope.itemIds });
        const items = await trx
          .select({ id: ITEM.id, tier: ITEM.allocationTier, previousTier: ITEM.allocationExcludePreviousTier })
          .from(ITEM)
          .where(inArray(ITEM.id, itemIds))
          .orderBy(ITEM.id);
        if (items.some((item) => item.previousTier !== null)) {
          throw new ConflictException({ code: 'ALLOCATION_ALREADY_EXCLUDED' });
        }
        if (items.some((item) => item.tier === 'hold')) {
          throw new ConflictException({
            code: 'ALLOCATION_MANUAL_HOLD',
            message: '기존 보류 등급을 먼저 확인해 주세요',
          });
        }

        const frame = await this.tierReader.frame(trx, itemIds, 'hold');
        if (
          frame.targets.length !== items.length ||
          frame.targets.some((target, index) => target.id !== items[index].id || target.tier !== items[index].tier)
        ) {
          throw new ConflictException({ code: 'ALLOCATION_TIER_CHANGED' });
        }
        await this.tiers.change(
          {
            fulfillmentOrderItemIds: itemIds,
            tier: 'hold',
            previewToken: frame.token,
            reason: dto.reason,
            reasonCode: 'exclude_from_allocation',
            requestChannel: dto.requestChannel,
            csCaseId: dto.csCaseId,
            note: dto.note,
          },
          childKey(idempotencyKey, 'exclude'),
          actor,
          trx,
        );
        assertStockHoldScope(await loadStockHoldScope(trx, shipmentId));

        const at = new Date();
        for (const item of items) {
          const updated = await trx
            .update(ITEM)
            .set({
              allocationExcludePreviousTier: item.tier,
              allocationExcludeReason: dto.reason.trim(),
              allocationExcludedAt: at,
              updatedAt: at,
            })
            .where(and(eq(ITEM.id, item.id), eq(ITEM.allocationTier, 'hold')))
            .returning({ id: ITEM.id });
          if (updated.length !== 1) throw new ConflictException({ code: 'ALLOCATION_TIER_CHANGED' });
        }
        await this.audit.logUserActionRequired(
          'shipment.allocation_exclude',
          'fulfillment',
          `shipment.allocation_exclude ${shipmentId}`,
          { userId: actor.id },
          { shipmentId, itemIds, reason: dto.reason },
          trx,
        );
        const response = { shipmentId, changedItems: items.length };
        return { response, resourceType: 'shipment', resourceId: shipmentId };
      },
      tx,
    );
  }

  cancel(
    shipmentId: string,
    dto: ShipmentCommandReasonDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<AllocationExclusionResult> {
    this.workflowGate.assertV2MutationAllowed('shipment.allocation_exclude_cancel');
    if (!dto.reason.trim()) throw new BadRequestException('사유를 입력해 주세요');
    return this.commands.execute(
      {
        commandType: 'shipment.allocation_exclude_cancel',
        idempotencyKey,
        canonicalRequest: { shipmentId, actorId: actor.id, ...dto },
      },
      async (trx) => {
        const scope = await lockStockHoldScope(trx, shipmentId);
        const itemIds = await this.tierReader.loadTargetIds(trx, { fulfillmentOrderItemIds: scope.itemIds });
        const items = await trx
          .select({ id: ITEM.id, tier: ITEM.allocationTier, previousTier: ITEM.allocationExcludePreviousTier })
          .from(ITEM)
          .where(inArray(ITEM.id, itemIds))
          .orderBy(ITEM.id);
        if (
          items.length !== itemIds.length ||
          items.some((item) => item.previousTier === null || item.previousTier === 'hold' || item.tier !== 'hold')
        ) {
          throw new ConflictException({ code: 'ALLOCATION_NOT_EXCLUDED' });
        }

        // 제약은 제외 표지가 있으면 등급이 hold 여야 한다. 죽은 항목에도 표지가 남을 수 있으므로
        // 같은 잠금·트랜잭션에서 출고주문 범위 전체의 표지를 먼저 지운다.
        const at = new Date();
        const cleared = await trx
          .update(ITEM)
          .set({
            allocationExcludePreviousTier: null,
            allocationExcludeReason: null,
            allocationExcludedAt: null,
            updatedAt: at,
          })
          .where(inArray(ITEM.id, scope.itemIds))
          .returning({ id: ITEM.id });
        if (cleared.length !== scope.itemIds.length)
          throw new ConflictException({ code: 'ALLOCATION_EXCLUSION_CHANGED' });

        for (const tier of RESTORE_ORDER) {
          const group = items.filter((item) => item.previousTier === tier).map((item) => item.id);
          if (group.length === 0) continue;
          const expanded = await this.tierReader.loadTargetIds(trx, { fulfillmentOrderItemIds: group });
          if (expanded.length !== group.length || expanded.some((id, index) => id !== group[index])) {
            throw new ConflictException({ code: 'ALLOCATION_TIER_GROUP_CHANGED' });
          }
          const frame = await this.tierReader.frame(trx, group, tier);
          await this.tiers.change(
            {
              fulfillmentOrderItemIds: group,
              tier,
              previewToken: frame.token,
              reason: dto.reason,
              reasonCode: 'undo',
              requestChannel: dto.requestChannel,
              csCaseId: dto.csCaseId,
              note: dto.note,
            },
            childKey(idempotencyKey, `cancel:${tier}`),
            actor,
            trx,
          );
        }
        assertStockHoldScope(await loadStockHoldScope(trx, shipmentId));

        await this.audit.logUserActionRequired(
          'shipment.allocation_exclude_cancel',
          'fulfillment',
          `shipment.allocation_exclude_cancel ${shipmentId}`,
          { userId: actor.id },
          { shipmentId, itemIds, reason: dto.reason },
          trx,
        );
        const response = { shipmentId, changedItems: items.length };
        return { response, resourceType: 'shipment', resourceId: shipmentId };
      },
      tx,
    );
  }
}
