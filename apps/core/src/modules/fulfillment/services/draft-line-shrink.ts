import { ShipmentLineRow, ShipmentRow } from './shipment-aggregate';
import type { ManifestWriter } from '../shipment/shipment-manifest-edit';
import { shipmentOwnerOf } from '../shipment/shipment-owner';

/**
 * 작성 중 박스의 줄을 줄인다 — 줄 수량을 줄이거나, 통째로 빠지는 줄은 묘비 박스로 옮긴다(줄 수량 0 은 CHECK 가 막는다).
 * 예약은 건드리지 않는다: 줄 쓰기가 끝난 뒤 부르는 쪽이 그 (창고, SKU)를 맞추면(`StockAllocationSettler.settle`)
 * 줄인 줄은 줄 수량 안으로 줄고, 묘비로 옮긴 줄의 예약은 살아 있지 않은 상자의 떠돌이라 풀린다(재고 배정 설계 §4).
 * FO 항목은 건드리지 않는다: 고객 취소는 canceledQty 를, 구성 변경은 qty 를 줄이고
 * 그 차이가 «고객 취소»로 읽히느냐를 가른다(#1063 스펙 §6.3). 박스 상태는 호출자 몫이고, manifestVersion·recompute 는
 * 구성 편집의 문(`editShipmentManifest`)이 끝맺음에서 한다 — 그래서 문이 준 쓰기 도구로만 줄을 바꾼다.
 */
export async function shrinkDraftLines(
  writer: ManifestWriter,
  input: {
    shipment: ShipmentRow;
    lines: ReadonlyArray<{ line: ShipmentLineRow; qty: number }>;
    actorId: string;
    wholeShipment: boolean;
  },
): Promise<{ tombstone: ShipmentRow | null }> {
  // 박스 전체를 비우는 취소는 줄을 옮기지 않고 박스째 canceled 로 둔다(호출자가 상태를 바꾼다)
  if (input.wholeShipment) return { tombstone: null };

  let tombstone: ShipmentRow | null = null;
  if (input.lines.some(({ line, qty }) => qty === line.qty)) {
    // 묘비 상자는 **의도적으로 비번을 안 받는다.** 송장을 발행하지 않고 배송되지도 않으므로 실을 이유가 없고,
    // 실으면 배송 완료 파기가 영영 도달하지 않는 사본이 하나 더 생긴다(백스톱 배치만 남는다).
    tombstone = await writer.createShipment({
      owner: shipmentOwnerOf(input.shipment),
      status: 'canceled',
      shippingProfileId: input.shipment.shippingProfileId,
      recipientSnapshot: input.shipment.recipientSnapshot,
      entrancePassword: null,
      openedBy: input.actorId,
      openedAt: new Date(),
    });
  }
  for (const { line, qty } of input.lines) {
    if (qty === line.qty && tombstone) {
      await writer.moveLine(line.id, input.shipment.id, tombstone.id);
    } else {
      await writer.setLineQty(line.id, input.shipment.id, line.qty - qty);
    }
  }
  return { tombstone };
}
