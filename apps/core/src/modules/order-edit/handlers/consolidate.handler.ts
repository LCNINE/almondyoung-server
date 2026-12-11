import { Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import type { Permission } from '@app/authorization';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import type { ConsolidationOptionDto } from '../../fulfillment/dto/consolidation.dto';
import { canonicalConsolidationRecipient } from '../../fulfillment/services/consolidation-options';
import { ConsolidationOptionsReader } from '../../fulfillment/services/consolidation-options.reader';
import { ConsolidationService } from '../../fulfillment/services/consolidation.service';
import { linesShipFromWarehouse, profileSupportsLines } from '../../fulfillment/services/consolidation-eligibility';
import { loadProfileModes } from '../../fulfillment/services/consolidation-shipment-reads';
import { loadSellmateShipmentIds } from '../../fulfillment/services/sellmate-handed-over-shipments';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditInputOf,
  OrderEditRefusal,
  TransactionOrderEditHandler,
} from '../order-edit.types';

type ConsolidateEdit = OrderEditInputOf<'consolidate'>;

/** 적용이 쓰는 것 — 미리보기가 읽은 합칠 상자들의 버전(상자 id 순 — 받는 분을 정하는 출발 상자는 `recipientSourceShipmentId` 로 따로 넘긴다)·보고 있는 주문 말고 닿는 주문 id·효과 문구 */
interface ConsolidatePlan {
  sources: { shipmentId: string; expectedManifestVersion: number; expectedReservationVersion: number }[];
  otherOrderIds: string[];
  effects: OrderEditEffect[];
}

/** 커널의 `sameRecipient` — 정규화한 둘이 모두 있고 같아야 «같다». 비었거나 정규화가 안 되면 «다르다» */
function sameRecipient(left: unknown, right: unknown): boolean {
  const leftCanonical = canonicalConsolidationRecipient(left);
  const rightCanonical = canonicalConsolidationRecipient(right);
  return Boolean(leftCanonical && rightCanonical && JSON.stringify(leftCanonical) === JSON.stringify(rightCanonical));
}

/** 합친 상자가 받을 사람 = 출발 상자의 받는 분. 원본 상자마다·줄의 주문서 주소마다 그것과 다르면 «수취 정보 변경 확정» 권한이 든다 */
function overridesRecipient(
  entryRecipient: unknown,
  boxes: { recipientSnapshot: unknown }[],
  orderAddresses: unknown[],
): boolean {
  return (
    boxes.some((box) => !sameRecipient(box.recipientSnapshot, entryRecipient)) ||
    orderAddresses.some((address) => !sameRecipient(address, entryRecipient))
  );
}

const REASON_MESSAGES: Record<string, string> = {
  address_differs: '받는 분 주소가 다릅니다',
  incomplete_recipient: '받는 분 정보가 모자랍니다',
  unknown_customer: '같은 고객인지 알 수 없습니다',
};

/** 편집 «합치기» — 보고 있는 주문의 상자에 같은 고객의 다른 상자를 합치는 커널(`consolidate`)을 관문의 한 길로 감싼다 */
@Injectable()
export class ConsolidateEditHandler implements TransactionOrderEditHandler<'consolidate', ConsolidatePlan> {
  readonly mode = 'transaction' as const;
  readonly kind = 'consolidate';
  readonly permission: Permission = 'fulfillment.shipment.consolidate';

  constructor(
    private readonly consolidation: ConsolidationService,
    private readonly options: ConsolidationOptionsReader,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: ConsolidateEdit): Promise<HandlerPreview<ConsolidatePlan>> {
    if (!(await this.targets.shipmentInOrder(tx, salesOrderId, edit.shipmentId))) {
      return { refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상자가 아닙니다' } };
    }
    const entryRefusal = await this.entryBoxRefusal(tx, edit.shipmentId);
    if (entryRefusal) return { refusal: entryRefusal };
    const chosen = edit.withShipmentIds;
    if (chosen.includes(edit.shipmentId) || new Set(chosen).size !== chosen.length) {
      return {
        refusal: { code: 'ORDER_EDIT_BLOCKED', message: '합칠 상자가 겹칩니다. 다른 상자를 고르세요' },
      };
    }
    const { source, options } = await this.options.findOptions(edit.shipmentId, tx);
    const byId = new Map(options.map((option) => [option.shipmentId, option]));
    const picked: ConsolidationOptionDto[] = [];
    for (const shipmentId of chosen) {
      const option = byId.get(shipmentId);
      if (!option || !option.selectable) {
        const message = option
          ? (REASON_MESSAGES[option.reason] ?? '함께 합칠 수 없는 상자입니다')
          : '함께 합칠 수 없는 상자입니다';
        return { refusal: { code: 'ORDER_EDIT_BLOCKED', message } };
      }
      picked.push(option);
    }
    const allIds = [edit.shipmentId, ...chosen];
    if ((await loadSellmateShipmentIds(tx, allIds)).size > 0) {
      return {
        refusal: { code: 'ORDER_EDIT_BLOCKED', message: '셀메이트로 내보내는 상자가 있습니다. 셀메이트에서 고치세요' },
      };
    }

    const versions = await this.targets.shipmentVersions(tx, allIds);
    const orderIds = await this.targets.ordersOfShipments(tx, allIds);
    const orderNos = await this.orderNumbers(tx, orderIds);
    const effects: OrderEditEffect[] = [
      { text: `상자 ${allIds.length}개를 하나로 합칩니다 — 주문 ${orderNos.join(', ')}`, tone: 'neutral' },
    ];
    const deferred = [source, ...picked].some(
      (box) => box.status !== 'draft' || box.batchId !== null || box.waybillTrackingNo !== null,
    );
    if (deferred) {
      effects.push({ text: '송장 무효·작업 제외가 끝난 뒤 합쳐집니다(미뤄 둠)', tone: 'loss' });
    }
    const permissions: Permission[] = [];
    // 커널(`consolidation.service.ts`)과 같은 기준 — 열려 있지 않은 원본이 있거나 미뤄 둠이면 재개방
    if ([source, ...picked].some((box) => box.status !== 'draft') || deferred) {
      permissions.push('fulfillment.shipment.reopen');
    }
    const orderAddresses = await this.targets.orderAddressesOfShipments(tx, allIds);
    if (overridesRecipient(source.recipientSnapshot, [source, ...picked], orderAddresses)) {
      permissions.push('fulfillment.shipment.override_recipient');
    }
    return {
      refusal: null,
      fingerprint: {
        shipments: versions.map((v) => [v.id, v.status, v.manifestVersion, v.reservationVersion]),
      },
      effects,
      permissions,
      plan: {
        sources: versions.map((v) => ({
          shipmentId: v.id,
          expectedManifestVersion: v.manifestVersion,
          expectedReservationVersion: v.reservationVersion,
        })),
        otherOrderIds: orderIds.filter((id) => id !== salesOrderId),
        effects,
      },
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: ConsolidateEdit, plan: ConsolidatePlan): Promise<HandlerApplied> {
    const result = await this.consolidation.consolidate(
      {
        sources: plan.sources,
        recipientSourceShipmentId: edit.shipmentId,
        reason: ctx.reason,
        reasonCode: ctx.reasonCode ?? undefined,
        requestChannel: ctx.requestChannel ?? undefined,
        csCaseId: ctx.csCaseId ?? undefined,
        note: ctx.note ?? undefined,
      },
      ctx.kernelKey,
      { id: ctx.actor.id, roles: ctx.actor.roles },
      tx,
    );
    const deltas = [
      {
        type: 'shipment_consolidation' as const,
        operationId: result.operationId,
        operationStatus: result.operationStatus,
        sourceShipmentIds: result.sourceShipmentIds,
        targetShipmentId: result.targetShipmentId,
      },
    ];
    const links = [{ targetType: 'shipment_operation', targetId: result.operationId, relationName: 'applied_by' }];
    return {
      deltas,
      effects: plan.effects,
      links,
      relatedOrders: plan.otherOrderIds.map((salesOrderId) => ({ salesOrderId, deltas, links })),
      amendmentId: null,
    };
  }

  /**
   * 보고 있는 상자가 합치기의 출발이 될 수 있나 — 커널의 첫 판정(`assertInitialSourceStatusesSafe`·창고 직접 출고 여부)과 같은 기준.
   * 후보 상자는 `findOptions` 가 거르지만 출발 상자는 그대로 돌려주므로 여기서 본다.
   */
  private async entryBoxRefusal(tx: DbTx, shipmentId: string): Promise<OrderEditRefusal | null> {
    const facts = await this.targets.consolidationEntryFacts(tx, shipmentId);
    if (!facts || facts.lines.length === 0) {
      return { code: 'ORDER_EDIT_BLOCKED', message: '합칠 줄이 없는 상자입니다' };
    }
    const shipment = facts;
    const lines = facts.lines;
    if (shipment.status === 'recovery_required') {
      return { code: 'ORDER_EDIT_BOX_IN_WORK', message: '이미 합치기를 기다리는 상자입니다. 끝난 뒤 다시 하세요' };
    }
    if (shipment.status !== 'draft' && shipment.status !== 'planned') {
      return {
        code: 'ORDER_EDIT_BOX_NOT_DRAFT',
        message: '아직 나가지 않은 상자만 합칠 수 있습니다. 출고 준비에서 빼기로 되돌린 뒤 다시 하세요',
      };
    }
    if (shipment.supplierId !== null || !linesShipFromWarehouse(lines, shipment.shippingProfileId)) {
      return { code: 'ORDER_EDIT_BLOCKED', message: '입점사 직배 상품이 있는 상자는 합칠 수 없습니다' };
    }
    const profileModes = await loadProfileModes(tx, shipment.shippingProfileId ? [shipment.shippingProfileId] : []);
    if (!profileSupportsLines(profileModes.get(shipment.shippingProfileId ?? ''), lines)) {
      return {
        code: 'ORDER_EDIT_BLOCKED',
        message: '배송 프로필이 이 상자의 출고 방식을 지원하지 않아 합칠 수 없습니다',
      };
    }
    return null;
  }

  /** 고객에게 보이는 주문번호 — 없으면 채널 주문번호 */
  private async orderNumbers(tx: DbTx, salesOrderIds: string[]): Promise<string[]> {
    if (salesOrderIds.length === 0) return [];
    const rows = await tx
      .select({ display: wmsTables.salesOrders.displayOrderNo, channel: wmsTables.salesOrders.channelOrderId })
      .from(wmsTables.salesOrders)
      .where(inArray(wmsTables.salesOrders.id, salesOrderIds));
    return rows.map((row) => row.display ?? row.channel).sort();
  }
}
