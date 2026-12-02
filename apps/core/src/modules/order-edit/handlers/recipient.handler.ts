import { Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import type { Permission } from '@app/authorization';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { canonicalFulfillmentRequestHash } from '../../fulfillment/services/fulfillment-command.service';
import { loadSellmateShipmentIds } from '../../fulfillment/services/sellmate-handed-over-shipments';
import {
  resolveRecipientRevision,
  ShipmentPlanningService,
} from '../../fulfillment/services/shipment-planning.service';
import { RECIPIENT_FIELDS, RecipientField } from '../../sales-order/amendments/operator-edit-delta';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type {
  ApplyContext,
  HandlerApplied,
  HandlerPreview,
  OrderEditEffect,
  OrderEditInputOf,
  OrderEditRefusal,
  AddressInput,
  TransactionOrderEditHandler,
} from '../order-edit.types';

type RecipientEdit = OrderEditInputOf<'recipient'>;

/** 수령인 스냅샷에서 칸 단위로 비교하는 칸 — `entrancePassword` 는 스냅샷 밖이라 따로 본다 */
const SNAPSHOT_FIELDS = RECIPIENT_FIELDS.filter((field) => field !== 'entrancePassword');

const FIELD_LABELS: Readonly<Record<RecipientField, string>> = {
  recipientName: '받는 분',
  phone: '연락처',
  postalCode: '주소',
  roadAddress: '주소',
  detailAddress: '주소',
  deliveryNote: '배송 메모',
  entrancePassword: '공동현관 비밀번호',
};

interface BoxRecipient {
  id: string;
  recipientSnapshot: unknown;
  entrancePassword: string | null;
}

interface RecipientPlan {
  boxIds: string[];
  /** 실제로 바뀌는 상자 */
  changedIds: string[];
  /** 바뀌는 상자마다 커널에 넘길 스냅샷 — 폼이 안 보여 준 칸(통관 코드 등)은 상자 것을 그대로 둔다 */
  mergedByBox: Map<string, AddressInput>;
  fields: RecipientField[];
  /** 바뀌는 상자마다 커널에 넘길 상자 버전 */
  manifestVersions: Map<string, number>;
  /** 입점사에 넘겨서 건드리지 않는 상자 수 */
  handedOff: number;
  fingerprint: unknown;
}

/** 적용이 쓰는 것 — 바뀌는 상자·상자마다의 병합 스냅샷과 버전·바뀐 칸·함께 담긴 다른 주문 id·효과 문구 */
interface RecipientApplyPlan {
  changedIds: string[];
  mergedByBox: Map<string, AddressInput>;
  manifestVersions: Map<string, number>;
  fields: RecipientField[];
  otherOrderIds: string[];
  effects: OrderEditEffect[];
}

const refuse = (code: OrderEditRefusal['code'], message: string): { refusal: OrderEditRefusal } => ({
  refusal: { code, message },
});

/** 상자의 현재 스냅샷에서 폼 여섯 칸 밖의 칸은 두고, 그 위에 요청의 여섯 칸을 얹는다 */
function mergeSnapshot(current: unknown, requested: AddressInput): AddressInput {
  const kept =
    typeof current === 'object' && current !== null
      ? Object.fromEntries(Object.entries(current).filter(([key]) => !SNAPSHOT_FIELDS.some((field) => field === key)))
      : {};
  return {
    ...kept,
    recipientName: requested.recipientName,
    phone: requested.phone,
    postalCode: requested.postalCode,
    roadAddress: requested.roadAddress,
    detailAddress: requested.detailAddress,
    deliveryNote: requested.deliveryNote,
  };
}

function fieldValue(snapshot: unknown, field: string): unknown {
  if (typeof snapshot !== 'object' || snapshot === null) return undefined;
  const value: unknown = Reflect.get(snapshot, field);
  // 커널의 sameJson 과 같게 — 문자열은 앞뒤 공백을 자르고 null 은 없는 것으로 본다
  if (typeof value === 'string') return value.trim();
  return value ?? undefined;
}

/**
 * 편집 «배송지 바꾸기» — 아직 나가지 않은 작성 중 상자의 수령인만 고친다(커널 `reviseRecipient`).
 * 주문서 주소(`sales_orders.shipping_address`)는 쓰지 않는다: 채널 변경 대조가 그 값을 Medusa 스냅샷과 비교하므로,
 * 주문서를 바꾸면 다음 스냅샷 때 «채널이 주소를 바꿨다»로 읽혀 옛 주소로 되돌아간다.
 * 기록·미리보기·지문에는 값이 아니라 바뀐 칸 이름과 해시만 싣는다.
 */
@Injectable()
export class RecipientEditHandler implements TransactionOrderEditHandler<'recipient', RecipientApplyPlan> {
  readonly mode = 'transaction' as const;
  readonly kind = 'recipient';
  readonly permission: Permission = 'fulfillment.shipment.override_recipient';

  constructor(
    private readonly planning: ShipmentPlanningService,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: RecipientEdit): Promise<HandlerPreview<RecipientApplyPlan>> {
    const planned = await this.plan(tx, salesOrderId, edit);
    if ('refusal' in planned) return planned;
    const { plan } = planned;
    const effects: OrderEditEffect[] = [{ text: `바뀌는 것: ${this.fieldLabels(plan.fields)}`, tone: 'neutral' }];
    if (plan.changedIds.length > 1) {
      effects.push({ text: `상자 ${plan.changedIds.length}개에 함께 적용`, tone: 'neutral' });
    }
    if (plan.handedOff > 0) {
      effects.push({
        text: `입점사에 넘긴 상자 ${plan.handedOff}개는 바뀌지 않습니다. 입점사에 직접 알리세요`,
        tone: 'loss',
      });
    }
    const others = await this.otherOrders(tx, salesOrderId, plan.changedIds);
    if (others.length > 0) {
      effects.push({ text: `함께 담긴 다른 주문 ${others.length}건의 배송지도 바뀝니다`, tone: 'loss' });
    }
    const printCount = await this.targets.livePrintCount(tx, salesOrderId);
    if (printCount > 0) {
      effects.push({
        text: `인쇄물 ${printCount}건은 바꾸기 전 주소로 업체에 갑니다. 업체에 직접 알리세요`,
        tone: 'loss',
      });
    }
    return {
      refusal: null,
      permissions: [],
      fingerprint: plan.fingerprint,
      effects,
      plan: {
        changedIds: plan.changedIds,
        mergedByBox: plan.mergedByBox,
        manifestVersions: plan.manifestVersions,
        fields: plan.fields,
        otherOrderIds: others,
        effects,
      },
    };
  }

  async apply(tx: DbTx, ctx: ApplyContext, edit: RecipientEdit, plan: RecipientApplyPlan): Promise<HandlerApplied> {
    const manifestVersionOf = (id: string): number => {
      const version = plan.manifestVersions.get(id);
      if (version === undefined) throw new Error(`order edit: manifest version missing for shipment ${id}`);
      return version;
    };
    const operationIds: string[] = [];
    for (const id of plan.changedIds) {
      const result = await this.planning.reviseRecipient(
        id,
        {
          reason: ctx.reason,
          reasonCode: ctx.reasonCode ?? undefined,
          requestChannel: ctx.requestChannel ?? undefined,
          csCaseId: ctx.csCaseId ?? undefined,
          note: ctx.note ?? undefined,
          expectedManifestVersion: manifestVersionOf(id),
          recipientSnapshot: plan.mergedByBox.get(id),
          entrancePassword: edit.entrancePassword,
        },
        `${ctx.kernelKey}:${id}`,
        ctx.actor,
        tx,
      );
      operationIds.push(result.operationId);
    }
    const deltas = [{ type: 'recipient' as const, shipmentIds: plan.changedIds, fields: plan.fields, operationIds }];
    const links = operationIds.map((targetId) => ({
      targetType: 'shipment_operation',
      targetId,
      relationName: 'applied_by',
    }));
    return {
      deltas,
      effects: plan.effects,
      links,
      relatedOrders: plan.otherOrderIds.map((salesOrderId) => ({ salesOrderId, deltas, links })),
      amendmentId: null,
    };
  }

  /** 거절 판정(순서 고정)과 바뀌는 상자·칸·지문 — 미리보기와 적용이 같은 길을 쓴다 */
  private async plan(
    tx: DbTx,
    salesOrderId: string,
    edit: RecipientEdit,
  ): Promise<{ refusal: OrderEditRefusal } | { plan: RecipientPlan }> {
    const live = await this.targets.liveShipmentsOfOrder(tx, salesOrderId);
    if (live.length === 0) {
      return refuse('ORDER_EDIT_BLOCKED', '배송지를 바꿀 상자가 없습니다 — 출고주문이 아직 없거나 모두 나갔습니다');
    }
    // 입점사에 넘긴 상자는 우리가 바꿀 수 없다 — 빼고 진행하되 효과로 알린다
    const handedOff = live.filter((box) => box.supplierHandoffId !== null).length;
    const targets = live.filter((box) => box.supplierHandoffId === null);
    if (targets.length === 0) {
      return refuse('ORDER_EDIT_BLOCKED', '입점사에 이미 넘긴 상자입니다. 입점사에 직접 알리세요');
    }
    if (targets.some((box) => box.status !== 'draft')) {
      return refuse(
        'ORDER_EDIT_BOX_NOT_DRAFT',
        '작성 중인 상자만 배송지를 바꿀 수 있습니다. 출고 준비에서 빼기로 작성 중으로 되돌린 뒤 다시 하세요',
      );
    }
    const boxIds = targets.map((box) => box.id);
    const sellmate = await loadSellmateShipmentIds(tx, boxIds);
    if (sellmate.size > 0) {
      return refuse('ORDER_EDIT_BLOCKED', '셀메이트로 내보내는 상자입니다. 셀메이트에서 고치세요');
    }
    for (const id of boxIds) {
      const inWork = await this.targets.boxWorkRefusal(tx, id);
      if (inWork) return { refusal: inWork };
    }

    const recipients = await this.recipientsOf(tx, boxIds);
    const changedIds: string[] = [];
    const mergedByBox = new Map<string, AddressInput>();
    const fieldSet = new Set<RecipientField>();
    for (const box of recipients) {
      const merged = edit.recipientSnapshot ? mergeSnapshot(box.recipientSnapshot, edit.recipientSnapshot) : undefined;
      const revision = resolveRecipientRevision(box, {
        recipientSnapshot: merged,
        entrancePassword: edit.entrancePassword,
      });
      if (!revision.snapshotChanged && !revision.passwordChanged) continue;
      changedIds.push(box.id);
      if (merged && revision.snapshotChanged) {
        mergedByBox.set(box.id, merged);
        for (const field of SNAPSHOT_FIELDS) {
          if (fieldValue(box.recipientSnapshot, field) !== fieldValue(merged, field)) fieldSet.add(field);
        }
      }
      if (revision.passwordChanged) fieldSet.add('entrancePassword');
    }
    if (changedIds.length === 0) {
      return refuse('ORDER_EDIT_NOTHING_TO_CHANGE', '바뀌는 것이 없습니다');
    }
    const versions = await this.targets.shipmentVersions(tx, boxIds);
    return {
      plan: {
        boxIds,
        handedOff,
        changedIds,
        mergedByBox,
        manifestVersions: new Map(versions.map((row) => [row.id, row.manifestVersion])),
        fields: RECIPIENT_FIELDS.filter((field) => fieldSet.has(field)),
        fingerprint: {
          boxes: versions,
          // 원문을 지문 객체에 넣지 않는다 — 해시만
          current: recipients.map((box) => ({
            id: box.id,
            hash: canonicalFulfillmentRequestHash({
              recipientSnapshot: box.recipientSnapshot,
              entrancePassword: box.entrancePassword,
            }),
          })),
        },
      },
    };
  }

  private async recipientsOf(tx: DbTx, shipmentIds: string[]): Promise<BoxRecipient[]> {
    const rows = await tx
      .select({
        id: wmsTables.shipments.id,
        recipientSnapshot: wmsTables.shipments.recipientSnapshot,
        entrancePassword: wmsTables.shipments.entrancePassword,
      })
      .from(wmsTables.shipments)
      .where(inArray(wmsTables.shipments.id, shipmentIds));
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  private async otherOrders(tx: DbTx, salesOrderId: string, shipmentIds: string[]): Promise<string[]> {
    return (await this.targets.ordersOfShipments(tx, shipmentIds)).filter((id) => id !== salesOrderId);
  }

  /** 칸 이름 → 한국어 — 주소 세 칸은 한 번만 */
  private fieldLabels(fields: RecipientField[]): string {
    return [...new Set(fields.map((field) => FIELD_LABELS[field]))].join(' · ');
  }
}
