// 서버가 입출고 기록에 남기는 내부 사유를 화면에 보일 말로 바꾼다.
// 저장값은 회송·적치·수동 출고를 가리는 판정에 쓰이므로 그대로 둔다.
// 물류앱도 이 파일을 직접 가져가므로 밖을 import 하지 않는다.

const REASON_TEXT = new Map([
  ['simple_inbound', '간편입고'],
  ['simple_inbound_fullscan', '간편입고'],
  ['individual_inbound', '개별입고'],
  ['planned_inbound', '발주 입고'],
  ['inbound_shipment', '선적 입고'],
  ['putaway_internal_move', '적치'],
  ['RETURN', '회송'],
  ['STOCKTAKING', '재고 실사'],
  ['Lost in transit', '이동 중 분실'],
  ['CANCEL', ''],
  ['PUTAWAY_CANCEL', ''],
]);

const RECALL_TEXT = new Map([
  ['carrier_handoff_failed', '택배사 인계 실패'],
  ['dispatch_mistake', '출고 오류'],
  ['address_correction', '주소 수정'],
  ['package_recovered', '상자 회수'],
]);

const ID_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Shipment \S+ dispatched$/, '송장 발송'],
  [/^stocktaking:\S+$/, '재고 실사'],
  [/^customer-return:\S+$/, '고객 반품'],
  [/^Transfer (?:to|from) warehouse \S+$/, '창고 이동'],
  [/^stock_entry_\S+$/, '입고'],
];

/** 취소라는 말뿐인 값은 빈 글, 사람이 쓴 글과 모르는 값은 원문을 돌려준다. */
export function stockReasonText(reason: string): string {
  const known = REASON_TEXT.get(reason) ?? ID_PATTERNS.find(([pattern]) => pattern.test(reason))?.[1];

  if (known !== undefined) return known;

  const recall = /^Recall \S+: (.+)$/.exec(reason);

  if (recall) return `송장 회수 · ${RECALL_TEXT.get(recall[1]) ?? recall[1]}`;

  return reason.replace(/^Force dispatch: /, '강제 발송 · ').replace(/^DAMAGE: /, '파손 · ');
}
