import { Injectable } from '@nestjs/common';
import type { Permission } from '@app/authorization';
import { DbTx } from '../../inventory/schema/inventory.schema';
import type { AllocationTierTargetDto } from '../../fulfillment/dto/allocation-tier.dto';
import { AllocationTierManager } from '../../fulfillment/allocation-tier/allocation-tier.manager';
import { AllocationTierReader, TierChangeDescription } from '../../fulfillment/allocation-tier/allocation-tier.reader';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditHandler,
  OrderEditInputOf,
} from '../order-edit.types';

type TierEdit = OrderEditInputOf<'allocation_tier'>;
type TierLine = TierChangeDescription['gains'][number];

const lineText = (line: TierLine): string => `${line.orderNo} ${line.skuName} ${line.fromQty}→${line.toQty}개`;

/** 편집 «배정 순위» — 커널(순위 명령)의 미리보기·적용을 관문의 한 길로 감싼다 */
@Injectable()
export class AllocationTierEditHandler implements OrderEditHandler<'allocation_tier'> {
  readonly kind = 'allocation_tier';
  readonly permission: Permission = 'fulfillment.reservation.transfer';

  constructor(
    private readonly tiers: AllocationTierReader,
    private readonly tierManager: AllocationTierManager,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: TierEdit): Promise<HandlerPreview> {
    const target = await this.targetOf(tx, salesOrderId, edit);
    if ('refusal' in target) return { refusal: target.refusal };
    const seen = await this.tiers.preview(target.target, tx);
    if (seen.blocked) {
      return {
        refusal: {
          code: 'ORDER_EDIT_BLOCKED',
          message:
            seen.blocked === 'allocation_excluded'
              ? '배정 제외를 해제한 뒤 순위를 바꿔 주세요'
              : seen.blocked === 'handed_over'
                ? '셀메이트에 넘긴 주문은 순위를 바꿀 수 없습니다'
                : '입점사 상자는 순위를 바꿀 수 없습니다',
        },
      };
    }
    if (seen.nothingToChange) {
      return { refusal: { code: 'ORDER_EDIT_NOTHING_TO_CHANGE', message: '이미 그 순위입니다' } };
    }
    const effects: OrderEditEffect[] = [
      ...seen.gains.map((line) => ({ text: lineText(line), tone: 'gain' as const })),
      ...seen.losses.map((line) => ({ text: lineText(line), tone: 'loss' as const })),
    ];
    return { refusal: null, fingerprint: { tierToken: seen.token }, effects };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: TierEdit): Promise<HandlerApplied> {
    const target = await this.targetOf(tx, ctx.salesOrderId, edit);
    if ('refusal' in target) throw new Error('order edit target vanished between preview and apply');
    // 같은 트랜잭션에서 커널 미리보기를 다시 불러 그 토큰으로 적용한다 — 관문이 이미 지문(토큰)을 견줬다
    const seen = await this.tiers.preview(target.target, tx);
    const result = await this.tierManager.change(
      {
        ...target.target,
        reason: ctx.reason,
        reasonCode: ctx.reasonCode ?? undefined,
        requestChannel: ctx.requestChannel ?? undefined,
        csCaseId: ctx.csCaseId ?? undefined,
        previewToken: seen.token,
      },
      ctx.kernelKey,
      ctx.actor,
      tx,
    );
    const itemIds = await this.tiers.loadTargetIds(tx, target.target);
    return {
      deltas: [
        { type: 'allocation_tier', fulfillmentOrderItemIds: itemIds, tier: edit.tier, changeId: result.changeId },
      ],
      effects: [
        ...result.gains.map((line) => ({ text: lineText(line), tone: 'gain' as const })),
        ...result.losses.map((line) => ({ text: lineText(line), tone: 'loss' as const })),
      ],
      links: result.changeId
        ? [{ targetType: 'allocation_tier_change', targetId: result.changeId, relationName: 'applied_by' }]
        : [],
      relatedOrders: [],
      amendmentId: null,
    };
  }

  /** 커널 대상 — 항목을 안 주면 그 주문의 출고주문 전체, 주면 그 항목들(다른 주문 것이 섞이면 거절) */
  private async targetOf(
    tx: DbTx,
    salesOrderId: string,
    edit: TierEdit,
  ): Promise<{ target: AllocationTierTargetDto } | { refusal: NonNullable<HandlerPreview['refusal']> }> {
    const itemIds = edit.fulfillmentOrderItemIds ?? [];
    if (itemIds.length > 0) {
      if (!(await this.targets.itemsInOrder(tx, salesOrderId, itemIds))) {
        return {
          refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 항목이 아닌 것이 섞여 있습니다' },
        };
      }
      return { target: { fulfillmentOrderItemIds: itemIds, tier: edit.tier } };
    }
    const order = await this.targets.orderState(tx, salesOrderId);
    if (!order?.fulfillmentOrderId) {
      return { refusal: { code: 'ORDER_EDIT_BLOCKED', message: '출고주문이 아직 없습니다' } };
    }
    return { target: { fulfillmentOrderId: order.fulfillmentOrderId, tier: edit.tier } };
  }
}
