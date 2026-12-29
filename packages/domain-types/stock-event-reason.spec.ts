import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHIPMENT_OPERATION_REASONS } from 'apps/core/src/modules/fulfillment/shipment/shipment-operation-reasons';
import { stockReasonText } from './stock-event-reason';

const id = '052c3508-0141-44d6-9b8b-b9fe38f9276f';

describe('입출고 기록의 사유', () => {
  it.each([
    ['simple_inbound', '간편입고'],
    ['simple_inbound_fullscan', '간편입고'],
    ['individual_inbound', '개별입고'],
    ['planned_inbound', '발주 입고'],
    ['inbound_shipment', '선적 입고'],
    ['putaway_internal_move', '적치'],
    ['RETURN', '회송'],
    ['STOCKTAKING', '재고 실사'],
    ['stock_entry_manual', '입고'],
    [`stock_entry_for_variant_${id}`, '입고'],
    [`Shipment ${id} dispatched`, '송장 발송'],
    ['Force dispatch: 고객이 빨리 요청', '강제 발송 · 고객이 빨리 요청'],
    [`Recall ${id}: dispatch_mistake`, '송장 회수 · 출고 오류'],
    [`Recall ${id}: new_code`, '송장 회수 · new_code'],
    [`stocktaking:${id}`, '재고 실사'],
    [`customer-return:${id}`, '고객 반품'],
    [`Transfer to warehouse ${id}`, '창고 이동'],
    [`Transfer from warehouse ${id}`, '창고 이동'],
    ['Lost in transit', '이동 중 분실'],
    ['DAMAGE: 상자 젖음', '파손 · 상자 젖음'],
  ])('%s → %s', (reason, text) => {
    expect(stockReasonText(reason)).toBe(text);
  });

  it.each(['CANCEL', 'PUTAWAY_CANCEL'])('취소라는 말뿐인 %s 는 비운다', (reason) => {
    expect(stockReasonText(reason)).toBe('');
  });

  it.each(['포장 찢어짐', '출고 · 파손', '입고 취소', 'RETURN 상자', 'unknown_tag', 'constructor'])(
    '사람이 쓴 글과 모르는 값은 그대로 둔다: %s',
    (reason) => {
      expect(stockReasonText(reason)).toBe(reason);
    },
  );

  it('회수 사유는 core 와 같은 말을 쓴다', () => {
    for (const { code, label } of SHIPMENT_OPERATION_REASONS.recall) {
      expect(stockReasonText(`Recall ${id}: ${code}`)).toBe(`송장 회수 · ${label}`);
    }
  });

  it('물류앱이 그대로 가져가므로 밖을 import 하지 않는다', () => {
    const source = readFileSync(join(__dirname, 'stock-event-reason.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*import\s|\bfrom\s+['"]|require\(/m);
  });
});
