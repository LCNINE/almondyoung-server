import { Injectable } from '@nestjs/common';
import type { Permission } from '@app/authorization';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { VariantDisplayNameReader } from '../../catalog/core/products/variant-display-name.reader';
import { ExchangeShipmentOpener } from '../../fulfillment/exchange-shipment/exchange-shipment-opener';
import { selectEntrancePassword } from '../../fulfillment/services/entrance-password.selection';
import { selectFrozenCompositions } from '../../product-matching/line-composition/frozen-compositions';
import {
  CompositionItem,
  LineForComposition,
  resolveLineComposition,
  sortComposition,
} from '../../product-matching/line-composition/line-composition';
import { ProductSkuMappingService } from '../../product-matching/services/product-sku-mapping.service';
import { ExtraSendLineCreator, ExtraSendLineSpec } from '../../sales-order/extra-send/extra-send-line.creator';
import {
  SEND_EXTRA_NO_REMAINING,
  hasPurchasedRemaining,
  purchasedRemainingByLine,
  resendLimitRefusal,
} from '../../sales-order/extra-send/send-extra-remaining';
import { ExtraSendReason, RESEND_REASONS, isCoreAddedLine } from '../../sales-order/lines/core-added-line';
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

type SendExtraEdit = OrderEditInputOf<'send_extra'>;
type ResendReason = Extract<ExtraSendReason, 'missing' | 'damaged'>;

const REASON_LABELS: Readonly<Record<ExtraSendReason, string>> = {
  missing: '누락 재발송',
  damaged: '파손 재발송',
  sample: '샘플',
  service: '서비스',
};

/** 미리보기가 해석한 줄 하나 — 생성기에 넘길 spec 과 opener 에 넘길 품목·구성 */
interface ResolvedExtraLine {
  spec: ExtraSendLineSpec;
  variantId: string;
  productName: string;
  quantity: number;
  /** 재발송이면 원래 줄의 굳은 구성(생성기가 같은 행을 복사한다), 샘플·서비스면 지금 상품매칭의 구성. SKU 순 */
  composition: CompositionItem[];
}

/** 적용이 쓰는 것 — 미리보기가 읽은 FO·해석한 줄·받는 분·효과 문구. 적용은 아무것도 다시 읽지 않는다 */
interface SendExtraPlan {
  fulfillmentOrderId: string;
  lines: ResolvedExtraLine[];
  recipientSnapshot: unknown;
  entrancePassword: string | null;
  effects: OrderEditEffect[];
}

/** 사유에 맞는 칸만 고른 줄 — 재발송이면 원래 줄 id, 샘플·서비스면 품목 id */
interface ChosenLine {
  targetId: string;
  quantity: number;
}

const blocked = (message: string): { refusal: OrderEditRefusal } => ({
  refusal: { code: 'ORDER_EDIT_BLOCKED', message },
});

function isResendReason(reason: ExtraSendReason): reason is ResendReason {
  return RESEND_REASONS.includes(reason);
}

/** 샘플·서비스 품목의 구성 판정에 쓰는 줄 모양 — 새 줄은 창고에서 내보내는 물리 상품이고 아직 구성을 굳히지 않았다 */
function newLineShape(variantId: string): LineForComposition {
  return {
    id: variantId,
    fulfillmentKind: 'physical',
    requiresShipping: true,
    compositionSource: null,
    almondDesignId: null,
    printFileId: null,
  };
}

/**
 * 모양 판정(거절 1) — 재발송은 원래 줄만, 샘플·서비스는 품목만 고른다(둘 다·둘 다 없음은 거절). 같은 대상을 두 번 고르면 거절.
 * 통과하면 사유에 맞는 칸만 남긴 줄을 돌려준다
 */
function chooseLines(edit: SendExtraEdit): { refusal: string } | { lines: ChosenLine[] } {
  const resend = isResendReason(edit.reason);
  const lines: ChosenLine[] = [];
  for (const line of edit.lines) {
    const resendOfLineId = line.resendOfLineId ?? null;
    const variantId = line.variantId ?? null;
    if (resend) {
      if (resendOfLineId === null || variantId !== null) {
        return { refusal: '누락·파손 재발송은 이 주문의 상품 줄을 골라 다시 보냅니다' };
      }
      lines.push({ targetId: resendOfLineId, quantity: line.quantity });
    } else {
      if (variantId === null || resendOfLineId !== null) {
        return { refusal: '샘플·서비스는 보낼 상품을 검색해 고릅니다' };
      }
      lines.push({ targetId: variantId, quantity: line.quantity });
    }
  }
  if (new Set(lines.map((line) => line.targetId)).size !== lines.length) {
    return { refusal: '같은 상품을 두 번 골랐습니다' };
  }
  return { lines };
}

/**
 * 편집 «보낼 것 더하기» — 돈 없이 더 보낼 것(누락·파손 재발송, 샘플·서비스)을 같은 판매주문의 0원 줄로 더하고 새 작성 중 상자에 담는다.
 * 판매주문 쪽 쓰기는 `ExtraSendLineCreator`(판매주문 행 잠금 → 0원 줄·구성), 출고 쪽 쓰기는 교환 열기와 같은 `ExchangeShipmentOpener`
 * (FO 잠금 → FO 항목·작성 중 상자 → 맞추기 한 번)가 한다. 관문은 줄·구성·출고 표를 직접 쓰지 않는다.
 * 새 상자의 받는 분은 그 주문의 가장 최근 상자의 것이다 — 배송지 편집이 상자만 바꾸기 때문이다. 상자가 없으면 주문서 주소.
 * opener 가 영어 400·500 으로 막는 것(FO 없음·창고 없는 FO·직배 SKU)은 미리보기가 먼저 한국어로 거절한다.
 */
@Injectable()
export class SendExtraEditHandler implements TransactionOrderEditHandler<'send_extra', SendExtraPlan> {
  readonly mode = 'transaction' as const;
  readonly kind = 'send_extra';
  /** 교환 상자 보내기 라우트와 같은 권한 */
  readonly permission: Permission = 'order.claim.write';

  constructor(
    private readonly targets: OrderEditTargetReader,
    private readonly creator: ExtraSendLineCreator,
    private readonly opener: ExchangeShipmentOpener,
    private readonly names: VariantDisplayNameReader,
    private readonly matching: ProductSkuMappingService,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: SendExtraEdit): Promise<HandlerPreview<SendExtraPlan>> {
    const chosen = chooseLines(edit);
    if ('refusal' in chosen) return blocked(chosen.refusal);

    const remainingByLine = await purchasedRemainingByLine(tx, salesOrderId);
    if (!hasPurchasedRemaining(remainingByLine)) return { refusal: SEND_EXTRA_NO_REMAINING };

    const resolved = isResendReason(edit.reason)
      ? await this.resolveResends(tx, salesOrderId, edit.reason, chosen.lines, remainingByLine)
      : await this.resolveNew(tx, edit.reason, chosen.lines);
    if ('refusal' in resolved) return { refusal: resolved.refusal };

    const fo = await this.targets.fulfillmentOrderOf(tx, salesOrderId);
    if (!fo) {
      return blocked('출고주문이 아직 없는 주문엔 보낼 것을 더할 수 없습니다 — 출고주문이 생긴 뒤 다시 하세요');
    }
    if (fo.warehouseId === null) return blocked('창고에서 내보내는 주문이 아니라 보낼 것을 더할 수 없습니다');

    const skuIds = resolved.lines.flatMap((line) => line.composition.map((item) => item.skuId));
    if ((await this.targets.dropShippedSkuIds(tx, skuIds)).size > 0) {
      return blocked('입점사 직배 상품은 아직 더해 보낼 수 없습니다');
    }

    const latest = await this.targets.latestRecipientOfOrder(tx, salesOrderId);
    const alreadyAdded = [...(await this.targets.extraSendLineIds(tx, salesOrderId))].sort();
    let recipientSnapshot: unknown;
    let entrancePassword: string | null;
    if (latest) {
      recipientSnapshot = latest.recipientSnapshot;
      entrancePassword = latest.entrancePassword;
    } else {
      // 교환 열기와 같은 대체 — 주문서 주소와 주문의 비밀번호
      const order = await this.targets.orderRecipient(tx, salesOrderId);
      recipientSnapshot = order.shippingAddress;
      entrancePassword = selectEntrancePassword([
        { orderDate: order.orderDate, entrancePassword: order.entrancePassword },
      ]);
    }

    const label = REASON_LABELS[edit.reason];
    const effects: OrderEditEffect[] = [
      ...resolved.lines.map((line) => ({
        text: `${line.productName} ${line.quantity}개를 0원으로 더 보냅니다(${label})`,
        tone: 'gain' as const,
      })),
      {
        text: latest
          ? '새 상자를 엽니다 — 받는 분은 이 주문의 가장 최근 상자 주소입니다'
          : '새 상자를 엽니다 — 받는 분은 주문서 주소입니다',
        tone: 'neutral',
      },
    ];
    return {
      refusal: null,
      permissions: [],
      // 토큰은 sha256 이라 받는 분 스냅샷을 담아도 주소가 새지 않는다
      fingerprint: {
        foId: fo.id,
        // 이 주문에 이미 더한 줄 — 적용 응답을 잃고 새 키로 같은 본문·토큰을 다시 보내면 낡은 미리보기로 거절되게 한다(더하기는
        // 몇 번이든 «바뀌는 것이 있는» 편집이라 이것 없이는 같은 것이 두 번 나간다)
        extraLines: alreadyAdded,
        lines: resolved.lines.map((line, index) => ({
          id: chosen.lines[index].targetId,
          quantity: line.quantity,
          composition: line.composition,
        })),
        recipient: latest
          ? {
              shipmentId: latest.shipmentId,
              recipientSnapshot: latest.recipientSnapshot,
              entrancePassword: latest.entrancePassword,
            }
          : null,
      },
      effects,
      plan: { fulfillmentOrderId: fo.id, lines: resolved.lines, recipientSnapshot, entrancePassword, effects },
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: SendExtraEdit, plan: SendExtraPlan): Promise<HandlerApplied> {
    // ① 판매주문 행 잠금 → 0원 줄·구성 ② FO 잠금 → FO 항목·작성 중 상자 → 맞추기 한 번
    const lineIds = await this.creator.create(
      tx,
      ctx.salesOrderId,
      plan.lines.map((line) => line.spec),
    );
    const opened = await this.opener.open(tx, {
      salesOrderId: ctx.salesOrderId,
      lines: plan.lines.map((line, index) => ({
        salesOrderLineId: lineIds[index],
        variantId: line.variantId,
        quantity: line.quantity,
        composition: line.composition,
      })),
      recipientSnapshot: plan.recipientSnapshot,
      entrancePassword: plan.entrancePassword,
    });
    return {
      deltas: [
        {
          type: 'extra_send',
          reason: edit.reason,
          lines: plan.lines.map((line, index) => ({
            salesOrderLineId: lineIds[index],
            resendOfLineId: line.spec.kind === 'resend' ? line.spec.sourceLineId : null,
            variantId: line.variantId,
            quantity: line.quantity,
          })),
          fulfillmentOrderId: opened.fulfillmentOrderId,
          shipmentId: opened.shipmentId,
        },
      ],
      effects: plan.effects,
      links: [{ targetType: 'shipment', targetId: opened.shipmentId, relationName: 'applied_by' }],
      relatedOrders: [],
      amendmentId: null,
    };
  }

  /** 재발송(거절 2~5) — 이 주문의 처음 산 줄이고, 취소되지 않은 수량 안이고, 구성이 굳어 있어야 한다 */
  private async resolveResends(
    tx: DbTx,
    salesOrderId: string,
    reason: ResendReason,
    chosen: ChosenLine[],
    remainingByLine: ReadonlyMap<string, number>,
  ): Promise<{ refusal: OrderEditRefusal } | { lines: ResolvedExtraLine[] }> {
    const ids = chosen.map((line) => line.targetId);
    const sources = new Map(
      (await this.targets.orderLinesForResend(tx, salesOrderId, ids)).map((line) => [line.id, line]),
    );
    if (ids.some((id) => !sources.has(id))) {
      return { refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상품 줄이 아닙니다' } };
    }
    const sourceOf = (id: string) => {
      const source = sources.get(id);
      if (!source) throw new Error(`resend source line vanished: ${id}`);
      return source;
    };
    if (chosen.some((line) => isCoreAddedLine(sourceOf(line.targetId)))) {
      return blocked('더한 줄은 다시 보낼 수 없습니다 — 처음 산 줄을 고르세요');
    }
    for (const line of chosen) {
      const source = sourceOf(line.targetId);
      const remaining = remainingByLine.get(source.id);
      if (remaining === undefined) throw new Error(`Resend source line has no purchased quantity: ${source.id}`);
      if (line.quantity > remaining) return { refusal: resendLimitRefusal(remaining) };
    }
    const frozen = await selectFrozenCompositions(tx, ids);
    if (ids.some((id) => (frozen.get(id) ?? []).length === 0)) {
      return blocked('구성이 정해지지 않은 상품(인쇄·디지털 등)은 다시 보낼 수 없습니다');
    }
    return {
      lines: chosen.map((line) => {
        const source = sourceOf(line.targetId);
        return {
          spec: { kind: 'resend', reason, sourceLineId: source.id, quantity: line.quantity },
          variantId: source.variantId,
          productName: source.productName,
          quantity: line.quantity,
          composition: sortComposition(frozen.get(source.id) ?? []),
        };
      }),
    };
  }

  /** 샘플·서비스(거절 5) — 판매 중인 품목이고 지금 상품매칭이 구성을 정해야 한다 */
  private async resolveNew(
    tx: DbTx,
    reason: Exclude<ExtraSendReason, ResendReason>,
    chosen: ChosenLine[],
  ): Promise<{ refusal: OrderEditRefusal } | { lines: ResolvedExtraLine[] }> {
    const names = await this.names.namesOf(
      chosen.map((line) => line.targetId),
      tx,
    );
    const lines: ResolvedExtraLine[] = [];
    for (const line of chosen) {
      const productName = names.get(line.targetId);
      if (productName === undefined) return blocked('판매 중인 상품을 찾을 수 없습니다');
      const resolution = resolveLineComposition(
        newLineShape(line.targetId),
        [],
        await this.matching.getByVariant(line.targetId, tx),
      );
      if (resolution.kind !== 'follow') return blocked('상품매칭이 없는 상품은 보낼 수 없습니다');
      const composition = sortComposition(resolution.items);
      lines.push({
        spec: { kind: 'new', reason, variantId: line.targetId, productName, quantity: line.quantity, composition },
        variantId: line.targetId,
        productName,
        quantity: line.quantity,
        composition,
      });
    }
    return { lines };
  }
}
