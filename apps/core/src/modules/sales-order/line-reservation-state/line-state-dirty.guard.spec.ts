import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * #1247 — 판매주문 줄 상태(예약·출고·전달·출고 전 취소)가 바뀌는 트랜잭션은 그 주문에 «더러움» 표시를 한다.
 * 표시 지점은 둘이다: 예약·출고·입점사·FO 수량 변화가 전부 지나는 `reprojectFulfillmentOrders`,
 * 취소 기록의 단 하나의 문 `recordSalesOrderCancellation`. 예약 행은 재고 배정 맞추기만 고치고,
 * 맞추기는 `applySettle` → `recomputeMany` → `syncReservationProjections` → `reprojectFulfillmentOrders` 로 지나간다.
 * 표시가 빠지면 폴러가 그 변화를 영영 내보내지 않고 Medusa 예약이 어긋난 채로 남는다 — 그래서 본문이
 * `markLineStateDirty*` 를 부르는지 소스로 지킨다.
 */
const ROOT = join(__dirname, '../../../../../..');

function functionBody(path: string, name: string): string {
  const source = readFileSync(join(ROOT, path), 'utf8');
  const start = source.indexOf(`export async function ${name}(`);
  if (start < 0) throw new Error(`${path} 에 ${name} 이 없다`);
  const end = source.indexOf('\n}\n', start);
  return source.slice(start, end < 0 ? undefined : end);
}

/** 클래스 메서드 본문 — 두 칸 들여쓴 `[private ]async name(` 부터 같은 들여쓰기의 닫는 `}` 까지. */
function methodBody(path: string, name: string): string {
  const source = readFileSync(join(ROOT, path), 'utf8');
  const found = [`\n  async ${name}(`, `\n  private async ${name}(`].map((head) => source.indexOf(head));
  const start = found.find((index) => index >= 0) ?? -1;
  if (start < 0) throw new Error(`${path} 에 ${name} 메서드가 없다`);
  const end = source.indexOf('\n  }\n', start);
  return source.slice(start, end < 0 ? undefined : end);
}

describe('줄 상태 더러움 표시 지점 (#1247)', () => {
  it.each([
    [
      'apps/core/src/modules/fulfillment/fulfillment-order/fulfillment-order-projection.ts',
      'reprojectFulfillmentOrders',
    ],
    ['apps/core/src/modules/sales-order/cancellation-record/record-cancellation.ts', 'recordSalesOrderCancellation'],
  ])('%s 의 %s 본문이 markLineStateDirty(ForFulfillmentOrders) 를 부른다', (path, name) => {
    expect(functionBody(path, name)).toMatch(/\bmarkLineStateDirty(ForFulfillmentOrders)?\(\s*(tx|trx)\b/);
  });

  it('StockAllocationSettler.applySettle 이 바뀐 상자를 recomputeMany 로 한 번에 다시 계산하고, 그 사슬이 reprojectFulfillmentOrders 에 닿는다', () => {
    const rsv = 'apps/core/src/modules/fulfillment/services/shipment-reservation.service.ts';
    expect(
      methodBody('apps/core/src/modules/fulfillment/stock-allocation/allocation-settler.ts', 'applySettle'),
    ).toMatch(/\bthis\.reservations\.recomputeMany\(/);
    expect(methodBody(rsv, 'recomputeMany')).toMatch(/\bthis\.syncReservationProjections\(/);
    expect(methodBody(rsv, 'syncReservationProjections')).toMatch(/\breprojectFulfillmentOrders\(/);
  });
});
