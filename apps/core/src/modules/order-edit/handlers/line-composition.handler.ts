import { Injectable } from '@nestjs/common';
import type { Permission } from '@app/authorization';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { LineCompositionEditReader } from '../../fulfillment/line-composition-edit/line-composition-edit.reader';
import { isBlockingBox } from '../../fulfillment/line-composition-edit/line-composition-edit.types';
import { LineCompositionEditService } from '../../fulfillment/line-composition-edit/line-composition-edit.service';
import { selectFrozenCompositions } from '../../product-matching/line-composition/frozen-compositions';
import {
  CompositionItem,
  sameComposition,
  sortComposition,
} from '../../product-matching/line-composition/line-composition';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import { LINE_COMPOSITION_NO_REMAINING } from '../line-composition-cancelled-refusal';
import { orderEditNote } from '../order-edit.manager';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditInputOf,
  TransactionOrderEditHandler,
} from '../order-edit.types';

type CompositionEdit = OrderEditInputOf<'line_composition'>;

/** 적용이 쓰는 것 — 미리보기가 읽은 지금 구성 */
interface CompositionPlan {
  current: CompositionItem[];
}

const compositionText = (items: readonly CompositionItem[], codes: Map<string, string>): string =>
  items.length === 0
    ? '(아직 정해지지 않음)'
    : items.map((item) => `${codes.get(item.skuId) ?? item.skuId} ×${item.qtyPerUnit}`).join(' + ');

/** 편집 «상품 바꾸기» — 라인 구성 커널(`assignToLine`)의 읽기·적용을 관문의 한 길로 감싼다. 새 판정 규칙은 없다 */
@Injectable()
export class LineCompositionEditHandler implements TransactionOrderEditHandler<'line_composition', CompositionPlan> {
  readonly mode = 'transaction' as const;
  readonly kind = 'line_composition';
  readonly permission: Permission = 'order.matching.write';

  constructor(
    private readonly compositions: LineCompositionEditService,
    private readonly kernelReader: LineCompositionEditReader,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: CompositionEdit): Promise<HandlerPreview<CompositionPlan>> {
    const remaining = await this.targets.lineRemainingForComposition(tx, salesOrderId, edit.salesOrderLineId);
    if (remaining === null) {
      return {
        refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상품이 아닙니다' },
      };
    }
    if (remaining <= 0) return { refusal: LINE_COMPOSITION_NO_REMAINING };

    const lineId = edit.salesOrderLineId;
    const boxes = (await this.kernelReader.boxesOfLines(tx, [lineId])).get(lineId) ?? [];
    if (boxes.some(isBlockingBox)) {
      return {
        refusal: {
          code: 'ORDER_EDIT_BOX_NOT_DRAFT',
          message: '작성 중이 아닌 상자에 담겨 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
        },
      };
    }
    for (const box of boxes) {
      const inWork = await this.targets.boxWorkRefusal(tx, box.shipmentId);
      if (inWork) return { refusal: inWork };
    }
    if (await this.kernelReader.lineInSupplierShipment(tx, lineId)) {
      return { refusal: { code: 'ORDER_EDIT_BLOCKED', message: '입점사 상자에 담긴 상품은 바꿀 수 없습니다' } };
    }
    const current = (await selectFrozenCompositions(tx, [lineId])).get(lineId) ?? [];
    const after = sortComposition(edit.items);
    if (current.length > 0 && sameComposition(current, after)) {
      return { refusal: { code: 'ORDER_EDIT_NOTHING_TO_CHANGE', message: '이미 그 구성입니다' } };
    }
    const versions = await this.targets.shipmentVersions(
      tx,
      boxes.map((box) => box.shipmentId),
    );
    const codes = await this.targets.skuCodes(
      tx,
      [...current, ...after].map((item) => item.skuId),
    );
    return {
      refusal: null,
      permissions: [],
      fingerprint: {
        current,
        boxes: versions.map((box) => ({ id: box.id, manifestVersion: box.manifestVersion })),
      },
      effects: [{ text: `${compositionText(current, codes)} → ${compositionText(after, codes)}`, tone: 'neutral' }],
      plan: { current },
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: CompositionEdit, plan: CompositionPlan): Promise<HandlerApplied> {
    const lineId = edit.salesOrderLineId;
    const before = plan.current;
    const result = await this.compositions.assignToLine(
      ctx.salesOrderId,
      lineId,
      { items: edit.items, note: orderEditNote(ctx.reason, ctx.note) ?? undefined },
      { id: ctx.actor.id },
      tx,
    );
    const codes = await this.targets.skuCodes(
      tx,
      [...before, ...result.items].map((item) => item.skuId),
    );
    const effects = [
      { text: `${compositionText(before, codes)} → ${compositionText(result.items, codes)}`, tone: 'neutral' as const },
    ];
    // 커널이 기록을 썼으면(FO 뒤) 그 행 하나만 — 관문이 두 번째 행을 쓰지 않는다. 안 썼으면(FO 전) 관문이 델타로 쓴다
    if (result.amendmentId)
      return { deltas: [], effects, links: [], relatedOrders: [], amendmentId: result.amendmentId };
    return {
      deltas: [{ type: 'line_composition', salesOrderLineId: lineId, before, after: result.items, shipmentIds: [] }],
      effects,
      links: [],
      relatedOrders: [],
      amendmentId: null,
    };
  }
}
