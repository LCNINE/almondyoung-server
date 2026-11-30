/**
 * 원장·예약을 앱 밖에서 직접 쓰는 셀메이트 스크립트의 끝 안내 한 줄.
 *
 * 앱의 명령은 입력이 바뀌는 트랜잭션에서 재고 배정을 맞추지만, 이 스크립트들(raw SQL 로 원장·예약을 쓴다)은 맞추지 않는다.
 * 그 뒤에 맞추기 명령을 돌려야 기다리던 주문이 늘어난 재고를 받고 판매 가능 수량이 맞는다 — 스크립트가 스스로 맞추지는 않는다.
 * 런북: docs/runbooks/selmate-stock-pipeline.md «Ⓖ 재고 배정 맞추기».
 */
export const SETTLE_NEXT_STEP =
  '👉 다음: 재고 배정 맞추기 — bash scripts/sellmate/run.sh <stage> ../ops/settle-stock-allocation (dry-run 먼저, 그다음 --apply). ' +
  '같은 날 Ⓒ close-shipped-shipments 를 돌린다면 그 뒤에 한 번.';
