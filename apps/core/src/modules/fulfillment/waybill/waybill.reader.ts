import { Injectable } from '@nestjs/common';
import { formatInTimeZone } from 'date-fns-tz';
import { and, asc, desc, eq, gt, inArray, notInArray, sql } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { DbTx, inventorySchema, inventoryTables } from '../../inventory/schema/inventory.schema';
import { canonicalFulfillmentRequestHash } from '../services/fulfillment-command.service';
import { WAYBILL, WAYBILL_TERMINAL_STATUSES } from './waybill.constants';
import type { IssueContext, LabelAllocation, ProfileSender, SenderPreviewInput, WaybillRow } from './waybill.types';
import { profileSenderOf } from './waybill-request.assembler';
import { warehouseIdOf } from '../shipment/shipment-owner';
import {
  lockSellmateWaybillApplyShared,
  loadSellmateUploadedShipmentIds,
} from '../services/sellmate-handed-over-shipments';
import { compatibleShippingProfileId } from '../services/shipping-profile';
import { labelLocationCode, labelSkuNameOf } from './label/label-items';

const W = inventoryTables.waybills;

/**
 * 라벨의 주문번호 — `주문일(KST yyyyMMdd)-화면 주문번호`. 수기 판매처 주문은 화면 번호 그대로, 화면 번호가 없는 주문(수기·위탁 업체 주문)은 채널 주문번호,
 * 그것도 없으면 null(라벨이 상관키로 떨어진다)
 */
export function labelOrderNoOf(order: {
  displayOrderNo: string | null;
  orderDate: Date | null;
  channelOrderId?: string | null;
  manualVendorId?: string | null;
}): string | null {
  if (order.manualVendorId && order.displayOrderNo) {
    return order.displayOrderNo;
  }

  if (!order.displayOrderNo || !order.orderDate) return order.channelOrderId || null;

  return `${formatInTimeZone(order.orderDate, 'Asia/Seoul', 'yyyyMMdd')}-${order.displayOrderNo}`;
}

@Injectable()
export class WaybillReader {
  constructor(@InjectTypedDb<typeof inventorySchema>() private readonly dbService: DbService<typeof inventorySchema>) {}

  recipientHashOf(recipientSnapshot: unknown): string {
    return canonicalFulfillmentRequestHash(recipientSnapshot);
  }

  /** 배송 프로필은 테넌트 DB 에 있다. HANJIN_SENDER_* 는 인스턴스 하나에 한 벌이라 다른 테넌트 이름이 찍힌다 */
  private async loadProfileSender(trx: DbTx, profileId: string | null): Promise<ProfileSender | null> {
    if (!profileId) return null;

    const p = inventoryTables.deliveryProfiles;
    const [profile] = await trx
      .select({ sender: p.senderSnapshot, origin: p.originAddressSnapshot })
      .from(p)
      .where(eq(p.id, profileId))
      .limit(1);

    return profile ? profileSenderOf(profile.sender, profile.origin) : null;
  }

  async loadIssueContext(trx: DbTx, shipmentId: string): Promise<IssueContext> {
    const [shipment] = await trx
      .select()
      .from(inventoryTables.shipments)
      .where(eq(inventoryTables.shipments.id, shipmentId))
      .limit(1);
    if (!shipment) throw new NotFoundError(`${WAYBILL.ERROR.SHIPMENT_NOT_FOUND}: ${shipmentId}`);
    warehouseIdOf(shipment);
    const rows = await trx
      .select({
        skuId: inventoryTables.shipmentLines.skuId,
        skuName: inventoryTables.skus.name,
        productName: inventoryTables.salesOrderLines.productName,
        quantity: inventoryTables.shipmentLines.qty,
        displayOrderNo: inventoryTables.salesOrders.displayOrderNo,
        orderDate: inventoryTables.salesOrders.orderDate,
        channelOrderId: inventoryTables.salesOrders.channelOrderId,
        manualVendorId: inventoryTables.salesOrders.manualVendorId,
      })
      .from(inventoryTables.shipmentLines)
      .innerJoin(
        inventoryTables.fulfillmentOrderItems,
        eq(inventoryTables.fulfillmentOrderItems.id, inventoryTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        inventoryTables.fulfillmentOrders,
        eq(inventoryTables.fulfillmentOrders.id, inventoryTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .innerJoin(inventoryTables.skus, eq(inventoryTables.skus.id, inventoryTables.shipmentLines.skuId))
      .leftJoin(
        inventoryTables.salesOrders,
        eq(inventoryTables.salesOrders.id, inventoryTables.fulfillmentOrders.salesOrderId),
      )
      .leftJoin(
        inventoryTables.salesOrderLines,
        sql`${inventoryTables.salesOrderLines.id}::text = ${inventoryTables.fulfillmentOrderItems.salesOrderLineId}`,
      )
      .where(eq(inventoryTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(inventoryTables.shipmentLines.id));
    if (!rows.length) throw new NotFoundError(`${WAYBILL.ERROR.SHIPMENT_NOT_FOUND}: ${shipmentId} has no lines`);

    return {
      shipmentId: shipment.id,
      status: shipment.status,
      manifestVersion: shipment.manifestVersion,
      recipientSnapshot: shipment.recipientSnapshot,
      lines: rows.map((r) => ({
        productName: r.productName ?? r.skuName ?? '',
        skuName: r.skuName ?? '',
        quantity: r.quantity,
        skuId: r.skuId,
      })),
      entrancePassword: shipment.entrancePassword,
      orderNos: [...new Set(rows.flatMap((r) => labelOrderNoOf(r) ?? []))],
      profileSender: await this.loadProfileSender(trx, shipment.shippingProfileId),
    };
  }

  /**
   * 발급 전 보내는 분 미리보기 재료. 발급이 보는 곳을 그대로 본다 — 활성 송장이 있으면 그 행의 sender_snapshot,
   * 없으면 상자의 배송 프로필. 확정 전(draft) 상자는 출고 준비의 확정(planMany)처럼 담긴 SKU 의 배송 프로필로 정한다
   */
  async loadSenderPreviewInputs(trx: DbTx, shipmentIds: readonly string[]): Promise<SenderPreviewInput[]> {
    const S = inventoryTables.shipments;
    const L = inventoryTables.shipmentLines;
    const ids = [...new Set(shipmentIds)];
    if (!ids.length) return [];

    const boxes = await trx
      .select({ id: S.id, status: S.status, shippingProfileId: S.shippingProfileId })
      .from(S)
      .where(inArray(S.id, ids));
    const actives = await trx
      .select({ shipmentId: W.shipmentId, source: W.source, status: W.status, senderSnapshot: W.senderSnapshot })
      .from(W)
      .where(and(inArray(W.shipmentId, ids), notInArray(W.status, [...WAYBILL_TERMINAL_STATUSES])));
    const draftIds = boxes.filter((box) => box.status === 'draft').map((box) => box.id);
    const draftLines = draftIds.length
      ? await trx
          .select({ shipmentId: L.shipmentId, profileId: inventoryTables.skus.deliveryProfileId })
          .from(L)
          .innerJoin(inventoryTables.skus, eq(inventoryTables.skus.id, L.skuId))
          .where(inArray(L.shipmentId, draftIds))
      : [];

    const profileIdOf = new Map<string, string | null>();
    for (const box of boxes) {
      profileIdOf.set(
        box.id,
        box.status === 'draft'
          ? compatibleShippingProfileId(
              draftLines.filter((line) => line.shipmentId === box.id).map((line) => line.profileId),
            )
          : box.shippingProfileId,
      );
    }
    const profileIds = [...new Set([...profileIdOf.values()].filter((id): id is string => !!id))];
    const P = inventoryTables.deliveryProfiles;
    const profiles = profileIds.length
      ? await trx
          .select({ id: P.id, sender: P.senderSnapshot, origin: P.originAddressSnapshot })
          .from(P)
          .where(inArray(P.id, profileIds))
      : [];

    return ids.map((shipmentId) => {
      const box = boxes.find((row) => row.id === shipmentId);
      if (!box) {
        return { shipmentId, found: false, beforePlan: false, profileIncompatible: false, profileSender: null };
      }
      const profileId = profileIdOf.get(shipmentId) ?? null;
      const profile = profiles.find((row) => row.id === profileId);
      const active = actives.find((row) => row.shipmentId === shipmentId);
      return {
        shipmentId,
        found: true,
        beforePlan: box.status === 'draft',
        profileIncompatible: box.status === 'draft' && profileId === null,
        ...(active
          ? {
              storedSender: active.senderSnapshot,
              manualWaybill: active.source === 'manual',
              activeStatus: active.status,
            }
          : {}),
        profileSender: profile ? profileSenderOf(profile.sender, profile.origin) : null,
      };
    });
  }

  /**
   * 셀메이트 송장이 올라간 주문의 상자인가 — 적용과 같은 키를 공유로 잡은 뒤 본다. 잠금은 tx 끝까지 쥐므로
   * 이 판정과 뒤따르는 송장 insert 사이에 적용이 끼어들지 못한다.
   */
  async isSellmateShippedBox(trx: DbTx, shipmentId: string): Promise<boolean> {
    await lockSellmateWaybillApplyShared(trx);
    return (await loadSellmateUploadedShipmentIds(trx, [shipmentId])).has(shipmentId);
  }

  /** 셀메이트 발송파일로 올라간 번호인가 — 업로드와 같은 규칙(공백·하이픈 제거)으로 견준다. 무효가 된 번호도 다시 쓰지 않는다 */
  async isSellmateTrackingNo(trx: DbTx, trackingNo: string): Promise<boolean> {
    const normalized = trackingNo.replace(/[\s-]/g, '');
    if (!normalized) return false;
    const [hit] = await trx
      .select({ id: inventoryTables.sellmateWaybills.id })
      .from(inventoryTables.sellmateWaybills)
      .where(eq(inventoryTables.sellmateWaybills.trackingNo, normalized))
      .limit(1);
    return hit !== undefined;
  }

  async getActiveWaybill(trx: DbTx, shipmentId: string): Promise<WaybillRow | undefined> {
    const [wb] = await trx
      .select()
      .from(W)
      .where(and(eq(W.shipmentId, shipmentId), notInArray(W.status, [...WAYBILL_TERMINAL_STATUSES])))
      .limit(1);
    return wb;
  }

  /**
   * 송장 품목 줄의 원천 — 박스의 활성 작업 항목에 매단 배정(수량 > 0)을 로케이션 코드·SKU 이름과 함께 읽는다.
   * 활성 작업 항목이 없으면 출고 완료(`completed`)된 마지막 작업 항목을 쓴다 — 출고된 박스의 송장 재출력(#913 동작,
   * 원장 Ruling F3). 배정 행은 지우거나 고치지 않으므로 출고 뒤에도 출력 때와 같은 내용·지문이 나온다. `excluded` 는
   * 박스가 그 배치에서 빠졌다는 뜻이라 어느 경우에도 쓰지 않는다. 활성 항목이 있으면 늘 그것이 먼저다 — 게이트와
   * 송장 스캔 상태가 보는 활성 박스의 동작은 이 대체와 무관하다.
   * 잠그지 않는다: 렌더·상태 조회는 읽기이고, 출력 확인·게이트는 호출자가 작업 항목 잠금을 이미 쥐고 있다.
   */
  async loadLabelAllocation(trx: DbTx, shipmentId: string): Promise<LabelAllocation> {
    const WI = inventoryTables.outboundBatchWorkItems;
    const A = inventoryTables.pickingSourceAllocations;
    const lines = await trx
      .select({ id: inventoryTables.shipmentLines.id, qty: inventoryTables.shipmentLines.qty })
      .from(inventoryTables.shipmentLines)
      .where(eq(inventoryTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(inventoryTables.shipmentLines.id));
    const [active] = await trx
      .select({ id: WI.id, status: WI.status, batchStartedAt: inventoryTables.outboundBatches.startedAt })
      .from(WI)
      .innerJoin(inventoryTables.outboundBatches, eq(inventoryTables.outboundBatches.id, WI.batchId))
      .where(and(eq(WI.shipmentId, shipmentId), notInArray(WI.status, ['completed', 'excluded'])))
      // 활성 행은 최대 하나다 — uq_outbound_work_item_active_shipment 가 보장한다.
      .limit(1);
    const item =
      active ??
      (
        await trx
          .select({ id: WI.id, batchStartedAt: inventoryTables.outboundBatches.startedAt })
          .from(WI)
          .innerJoin(inventoryTables.outboundBatches, eq(inventoryTables.outboundBatches.id, WI.batchId))
          .where(and(eq(WI.shipmentId, shipmentId), eq(WI.status, 'completed')))
          .orderBy(sql`${WI.completedAt} DESC NULLS LAST`, desc(WI.id))
          .limit(1)
      )[0];
    if (!item) return { workItemId: null, batchStarted: false, withdrawing: false, lines, rows: [] };
    const rows = await trx
      .select({
        shipmentLineId: A.shipmentLineId,
        locationCode: inventoryTables.locations.code,
        systemRole: inventoryTables.locations.systemRole,
        shelfCode: inventoryTables.skuShelfPositions.positionCode,
        skuId: inventoryTables.shipmentLines.skuId,
        skuName: inventoryTables.skus.name,
        optionKey: inventoryTables.skus.optionKey,
        qty: A.qty,
      })
      .from(A)
      .innerJoin(inventoryTables.locations, eq(inventoryTables.locations.id, A.sourceLocationId))
      .innerJoin(inventoryTables.shipmentLines, eq(inventoryTables.shipmentLines.id, A.shipmentLineId))
      .innerJoin(inventoryTables.skus, eq(inventoryTables.skus.id, inventoryTables.shipmentLines.skuId))
      .leftJoin(
        inventoryTables.skuShelfPositions,
        eq(inventoryTables.skuShelfPositions.skuId, inventoryTables.shipmentLines.skuId),
      )
      .where(and(eq(A.workItemId, item.id), gt(A.qty, 0)))
      .orderBy(asc(inventoryTables.locations.code), asc(inventoryTables.shipmentLines.skuId));
    return {
      workItemId: item.id,
      batchStarted: item.batchStartedAt !== null,
      withdrawing: active?.status === 'withdrawing',
      lines,
      rows: rows.map(({ systemRole, shelfCode, optionKey, ...row }) => ({
        ...row,
        skuName: labelSkuNameOf(row.skuName, optionKey),
        locationCode: labelLocationCode({ locationCode: row.locationCode, systemRole, shelfCode }),
      })),
    };
  }
}
