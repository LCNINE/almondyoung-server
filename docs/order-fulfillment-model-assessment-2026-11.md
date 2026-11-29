# 판매주문 → 출고주문 → 상자 → 예약: 이 구조는 오래 쓸 수 있나 (2026-11-29)

> 출처: 2026-11-29, 셀메이트 컷오버 보류(#1597) 뒤 «CS 허브가 없다 · 재고 배정이 cron 과 싸운다»는 피드백을 다루다가
> «이 흐름의 구조가 10년 이상 쓸 만큼 합리적인가»를 물은 데 대한 진단이다. 기준 커밋은 `281455239`(develop).
>
> **이 문서는 «사실과 판단»만 담는다. 진행 상태는 담지 않는다.**
> 근거는 예약 경로·스키마를 직접 읽은 것과 `docs/order-logistics-architecture-audit-2026-10.md`(이하 «10월 감사»)다.
> 피킹·반품 경로는 이번에 다시 읽지 않았다 — 그 부분의 판단은 10월 감사에 기댄다.
> 줄 수 같은 숫자는 적지 않고 재는 명령을 적는다(§5).

## 0. 한 줄 요약

**뼈대는 오래 간다. 그 위에 얹힌 것 셋은 지금 형태로는 오래 못 간다.**

1. 출고주문이 판매주문의 그림자다 — «우리가 보내는 것»의 정본 역할을 못 한다.
2. 같은 수량을 여러 곳에 적고 쓸 때마다 맞춘다.
3. 예약이 «누가 먼저 잡았나»의 이력으로 순서를 정한다.

모델 밖에서는 큰 서비스 파일과 공유 스키마 파일이 더 큰 위협이다(10월 감사 §3·§5.1).

## 1. 지금의 구조

| 층 | 테이블 | 답하는 질문 |
|---|---|---|
| 판매주문 라인 | `sales_order_lines` | 고객이 무엇을 샀나 (돈·채널의 세계) |
| 출고주문 항목 | `fulfillment_order_items` | 우리가 무엇을 보내야 하나 (SKU 의 세계) |
| 상자 줄 | `shipment_lines` | 어느 창고에서 어떤 묶음으로 나가나 |
| 예약 | `stock_reservations` | 그 묶음이 지금 재고를 쥐고 있나 |

### 1.1 예약은 정확히 무엇인가

«이 상자 줄이 이 창고의 이 SKU 를 몇 개 쓰겠다»는 **수량 주장**이다. 위치·실물 낱개와는 묶이지 않는다.

- **붙는 곳**: 상자 줄 하나(`shipment_line_id` NOT NULL). 주문 라인·출고주문에 직접 붙는 예약은 없다.
- **생길 때**: 출고주문을 만드는 트랜잭션이 상자와 줄을 만들고 줄마다 바로 시도한다(`fulfillments.service.ts`).
  모자라면 있는 만큼만 잡는다. 그 뒤는 10초 워커·입고 직후 재시도·우선할당·draft 상자 수정이 채운다.
  잡을 수 있는 것은 상자가 `draft` 일 때뿐이다(`ShipmentReservationService.assertDraft`).
- **사는 동안**: 판매 가능 수량과 «상자가 나갈 수 있나»가 확정 예약의 합으로 판정된다(가용 = 실물 − 확정 예약 합).
  바뀔 때마다 같은 트랜잭션에서 판매 가능 수량 재계산, 상자 `reservation_version` 증가, 출고주문 투영·불변식 검사가 따라간다.
- **끝날 때**: 상태값은 `confirmed`·`released` 둘만 실제로 쓰이고, 끝은 전부 `released` + 사유다 —
  출고(`shipment-dispatch:<시도 id>`, 원장 SHIP 과 함께), 피킹 중 실물 부족(`short-pick:…`), 취소·수량 감소·사람의 해제.
  출고 회수는 소모된 행을 두고 새 확정 행을 만든다.
- **고정**: draft 를 벗어난 상자의 예약은 출고 때까지 `confirmed` 로 남는다. 따로 굳히는 동작은 없고
  «draft 가 아니면 못 건드린다»가 곧 고정이다.

### 1.2 수요는 정확히 무엇인가

배정이 보는 수요는 **draft 상태인 창고 상자의 줄**이다. 키는 (창고, SKU), 크기는 줄 수량이다.

창고 재고에 대해 «상자 없는 수요»는 지속되는 상태로 존재하지 않는다 — 출고주문·항목·상자·줄·예약 시도가 한 트랜잭션이다.
재고를 못 받는 것처럼 보이는 셋은 모두 창고 재고의 수요가 아니다:
SKU 매칭이 안 돼 출고주문을 못 만든 주문(`fulfillment_order_creation_backlog`), 입점사 직배 줄(상자 주인이 입점사), 셀메이트에 넘긴 주문.
`fulfillment/unboxed-demand` 모듈은 그런 상태를 다루는 것이 아니라 취소가 출고주문 쪽 수량을 깎는 길의 이름이다.

## 2. 오래 갈 부분

- **네 층은 서로 다른 질문에 답한다.** 합칠 수 없고, 합치면 돈의 세계와 SKU 의 세계가 다시 엉킨다.
- **창고가 늘어도 버틴다.** 상자가 창고를 들고, 재고 경합은 (창고, SKU) 로 격리된다.
- **재고를 붙이는 단위가 상자 줄인 것이 맞다.** «5개 중 3개만 먼저»에서 어느 상자가 재고를 쥐는지는 줄 단위에서만 말할 수 있다.
- **나가는 길(출고·원장·운송장)은 깊다.** 10월 감사 §2 의 판정이고, 그 뒤 K1·K2·K6·K7(ADR-0045·0046·0047·0049)이 되돌리는 길도 메웠다.

## 3. 오래 못 갈 부분

### 3.1 출고주문이 판매주문의 그림자다

판매주문:출고주문이 0..1:0..1 로 강제돼 있고(`fulfillment_orders` 의 유니크 인덱스), 출고주문은 판매주문에서 한 번 복사된 뒤
독자적으로 바뀌는 일이 거의 없다. 그런데 이 층이 답하는 질문 — «우리가 무엇을 보내야 하나» — 이
CS 가 그 자리에서 고치고 싶어 하는 대상 그 자체다. 색상 대체·사은품 추가·수량 정정은 «고객이 산 것»은 그대로 두고 «보내는 것»만 바꾼다.

운영자 변경 기록(`sales_order_amendments`)은 이미 있지만 **적기만 하고 적용하지 않는다**(`SalesOrderAmendmentsService.create` 는 행과
`business_links` 만 넣는다). 실제로 고치는 기능은 단계별 화면에 흩어져 있다(나눠 보내기 = 정체 보드, 배송지 = 출고 준비, 취소 = 취소 창).

**판단**: 층을 없앨 게 아니라 제 역할을 줘야 한다. 출고주문 항목이 «보내는 것의 정본»이고, 주문 편집은 그 정본을 고치는 일이다.
셀메이트가 자유로운 것은 돈을 모르기 때문이다 — 우리도 돈이 움직이지 않는 편집은 이 층 안에서 끝낼 수 있다.

### 3.2 같은 수량을 여러 곳에 적는다

예약 수량이 예약 행의 합, 상자 줄 `reserved_qty`, 출고주문 항목 `reserved_qty`, 출고주문 `total_reserved_qty` 에 각각 있다.
출고주문에는 상자가 이미 든 값(창고·배송지·우선순위)도 남아 있다. 지금은 쓰기마다 다시 계산을 불러 맞춘다.

판매주문 쪽은 K6(ADR-0047)이 «사실 하나에 기록 하나»로 정리했다. 출고 쪽은 K3(출고주문 상태는 투영만 쓴다)가 상태까지만 했다.

**판단**: 당장 틀리지 않는다. 그러나 편집 경로가 늘수록 맞춰야 할 곳이 곱으로 는다. 편집기를 얹기 전에
«예약 행을 고치는 길»과 «수량 투영을 쓰는 길»을 각각 하나로 좁혀 두는 것이 값싸다.

### 3.3 예약이 이력으로 순서를 정한다

배정이 «지금의 수요·순위·재고»가 아니라 «누가 먼저 잡았나»의 누적이다. 그 결과로 생긴 장치들:

- 대기 순번을 예약 이력에서 역산한다(`reservation-queue-key.ts`).
- 분할이 새 줄에 순번을 물려준다(`shipment_lines.demand_requested_at`).
- 예약을 옮길 때 순번을 들고 가느냐로 `transfer` 와 `takeFrom` 이 갈린다.
- 우선할당이 선언이 아니라 한 번의 «가져오기» 명령이다(`stock-priority/`) — 내줄 주문을 사람이 고를 수 없다.
- 사람이 예약을 풀어도 10초 워커가 같은 주문에 다시 잡는다.

**판단**: 배정을 (수요, 순위, 재고)의 순수 함수로 바꾸면 위 장치가 전부 필요 없어진다.
설계는 `docs/superpowers/specs/2026-11-29-stock-allocation-function-design.md`.

### 3.4 역사의 잔재

`stock_reservations` 의 주석은 대상이 `FULFILLMENT_ORDER` 뿐이라고 적지만 실제 값은 `SHIPMENT_LINE` 이다.
`pending`·`active` 상태값, `timeout_at`, `fulfillment_order_item_id` 는 쓰는 곳이 없어 보인다(전수 확인 안 함 — §5 의 명령으로 잰다).

## 4. 모델 밖의 부담

테이블 구조와 별개로 코드 덩어리가 크다. 판매주문·상자 계획 서비스가 각각 수천 줄이고 세 모듈이 스키마 파일 하나를 공유한다.
10년을 위협하는 것은 모델보다 이쪽이다. 주문 편집을 기존 큰 서비스에 덧붙이면 더 커진다 — 별도 모듈로 둔다.

## 5. 다시 재는 명령

```bash
# 예약 행을 읽는 곳 (배정 저장 형식을 바꾸면 고쳐야 할 범위)
grep -rln "stock_reservations\|stockReservations" apps/core/src/modules --include=*.ts | grep -v "spec\|__support__\|schema"

# 예약을 고치는 호출자 (하나로 좁혀야 할 길)
grep -rn "reservePartial(\|releasePartial(\|releaseReservation(\|invalidateForShortPick(\|\.transfer(\|\.takeFrom(\|retargetConfirmed(\|restoreForRecall(\|consumeForDispatch(" \
  apps/core/src/modules --include=*.ts | grep -v "spec\|__support__\|shipment-reservation.service.ts"

# 예약 수량을 따로 적는 칼럼
grep -n "reserved_qty\|total_reserved_qty" apps/core/src/modules/inventory/schema/inventory.schema.ts

# 큰 서비스
wc -l apps/core/src/modules/sales-order/services/sales-orders.service.ts apps/core/src/modules/fulfillment/services/shipment-planning.service.ts

# 잔재 후보
grep -rn "timeoutAt\|timeout_at\|'pending'\|'active'" apps/core/src/modules --include=*.ts | grep -i reserv | grep -v spec
```
