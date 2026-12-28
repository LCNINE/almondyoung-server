# 입고 일부 취소와 입출고 기록 수정 — 설계

이슈 #1556 본문이 요구사항의 정본이다. 이 문서는 그것을 코드로 옮길 때 정한 것만 적는다.

## 1. 원장은 그대로 두고, 고친 것은 새 이벤트로 남긴다

- `stock_events` 는 고치지 않는다. 수량을 줄이거나 늘리면 차이만큼 새 이벤트를 쓰고, 새 이벤트의 `corrects_event_id` 가 원래 기록을 가리킨다.
- 한 번도 고치지 않은 기록을 전부 취소하면 지금처럼 역분개(`reversal_of_event_id`)한다. 고친 적이 있으면 역분개는 처음 수량을 되돌려 틀리므로, 남은 수량만큼 반대 방향의 정정 이벤트를 쓴다.
- 목록에는 역분개와 정정 이벤트가 나오지 않는다. 원래 기록 한 줄이 `남은 수량`으로 나온다.
- 남은 수량
  - 입고 회차 줄이 있는 기록: `inbound_receipt_lines.quantity - canceled_qty`
  - 나머지: 원래 수량 + 같은 방향 정정 합 - 반대 방향 정정 합
  - 역분개됐거나 0 이하이면 목록에서 빠진다.
- 회송은 정정이 아니다. 지금처럼 따로 한 줄(`ADJUST_DOWN`, reason `RETURN`)로 남고, 입고 줄의 수량을 줄이지 않는다.

| 하는 일 | 새 이벤트 | 회차 줄 |
|---|---|---|
| 입고 일부 취소·줄이기 | `ADJUST_DOWN` (원위치) | `canceled_qty += n` |
| 입고 늘리기 | `RECEIVE` (입고존) | `quantity += n` |
| 입고 창고 바꾸기 | `MOVE` (옛 창고 원위치 → 새 창고 입고존) | 새 창고의 새 회차로 옮기고 원위치도 바꾼다 |
| 재고 조정 고치기 | 차이만큼 `ADJUST_UP`/`ADJUST_DOWN` (원래 위치) | 없음 |

입고존이 아닌 선반으로 바로 받은 입고를 늘리면 늘어난 만큼도 그 원위치에 들어간다. 회차 줄 하나는 원위치 하나만 갖기 때문이다. 화면 문구도 이때는 "늘어난 수량은 받은 자리에 들어가요"다.

## 2. 저장

- `stock_events.corrects_event_id uuid null` — 부분 인덱스. 넣는 곳은 `StockEventStore.createEvent` 하나.
- `stock_event_details` — 기록 하나에 한 줄. `event_id`(PK, FK), `unit_cost bigint null`(공급가와 같은 폭), `supplier_id uuid null`, `memo varchar(255) null`, `in_progress boolean not null default false`, `updated_at`.
- `stock_event_notes` — 처리완료한 작업메모. `id, event_id, memo, actor_id, created_at`.
- `stock_event_edits` — 수정·삭제 내역. `id, event_id, kind('edit'|'delete'), work, actor_id, created_at`, 그리고 `warehouse_id / supplier_id / quantity / unit_cost / stock_qty` 의 `_before`·`_after`.
- 입고 기록의 작업메모 정본은 지금처럼 `inbound_receipt_lines.memo` 다. `stock_event_details.memo` 는 입고가 아닌 기록에만 쓴다.

### 원가와 공급처

- `createEvent` 가 정정이 아닌 새 이벤트마다 `stock_event_details` 를 함께 넣는다. 단가는 넘어온 `unitCost`, 없으면 재고 현황이 쓰는 공급가(`max(supply_price)`, 활성 버전), 없으면 null. 총 출고금액도 화면에 있으므로 입고만이 아니라 모든 기록에 저장한다.
- 발주 입고는 발주 단가와 발주 공급처를 넘긴다.
- 공급처가 저장돼 있지 않으면 이 순서로 보여 준다: 발주로 받은 입고는 발주 공급처, 그다음 그 상품의 공급처가 하나뿐일 때 그 공급처, 여럿이면 `-`.
- 배포 전 기록은 단가가 없어 `-` 로 나오고, 합계에서는 빠진다.

### 배포 전에 취소한 기록

목록에서 역분개를 숨기면 배포 전에 취소한 기록이 어디에도 보이지 않게 된다. 마이그레이션이 기존 역분개를 `stock_event_edits` 에 `kind='delete'`, `work='이전 취소'` 로 한 번 옮긴다. 재고 전후와 취소한 사람은 모르면 비운다. 마이그레이션과 core 배포 사이에 옛 core 가 취소한 기록은 여기 빠지므로, 배포가 끝난 뒤 같은 INSERT 를 한 번 더 실행한다(이미 있는 것은 건너뛴다).

## 3. 수정·삭제 내역을 남기는 곳

`withStockEventEdits(tx, { eventIds, work, actorId }, fn)` 하나가 전부 맡는다. 앞뒤 값을 읽어 달라졌으면 한 줄을 넣는다. 남은 수량이 0 이면 `delete`, 아니면 `edit`.

- 같은 기록을 동시에 고치지 못하게 이벤트 id 순으로 트랜잭션 advisory lock 을 먼저 잡는다. 다른 행 잠금보다 앞이라 기존 잠금 순서(상자 → 재고, 발주 → 라인 → 회차 줄)를 건드리지 않는다.
- 커널과 스토어는 내역을 남기지 않는다. 부르는 서비스가 감싼다: 직접 입고 취소, 발주 입고 취소, 선적 상자 취소, 적치 취소, 기록 취소, 출고 회수, 기록 수정.
- 재고 전후는 `고치기 전 창고`의 ON_HAND 합이다. 끝난 뒤 값을 읽고 바뀐 만큼 거꾸로 계산한다. 한 작업에서 같은 상품·창고의 기록을 여러 개 고치면 변화를 모두 더하고, 모든 줄에 같은 작업 전후 재고를 남긴다.
- 공급처 전후는 고칠 때 화면에 보이던 공급처(§2 의 순서)를 저장한다. 공급처를 고치지 않았으면 전후가 같다. 내역 목록은 저장된 값만 보여 주고, 없으면 `-` 다. 나중에 상품이나 발주의 공급처가 바뀌어도 내역은 그대로다.

## 4. 취소할 수 있는 수량

- `남은 입고존 수량 = quantity - putaway - returned - canceled`
- 선반으로 바로 받은 입고는 그 자리에서 자유로운 수량을 넘지 못한다.
- 작업 중인 주문이 잡은 수량(`missingQty`)을 뺀다. 이 값은 줄 하나를 조회할 때만 계산한다(`cancelableQty`).
- 수량을 안 보내는 옛 요청과 선적 상자 취소는 지금처럼 `손대지 않은 줄 전체`만 취소한다. 수량을 늘렸거나 창고를 옮긴 줄이면 409 로 거절한다. 옛 화면이 보던 것보다 많이 취소하지 않기 위해서다.

## 5. API

| 경로 | 권한 | 하는 일 |
|---|---|---|
| `GET /stocks/events` | `inventory.stock.read` | 목록. 창고가 선택으로 바뀌고 검색 조건·합계·금액이 는다 |
| `GET /stocks/events/:id` | `inventory.stock.read` | 수정·보기 창에 필요한 값과 한도 |
| `PATCH /stocks/events/:id` | `operate` 또는 `adjust` | 수량·창고·공급처·원가·작업메모·처리여부. 바뀐 항목마다 권한을 다시 본다 |
| `GET /stocks/event-edits` | `inventory.stock.read` | 수정된·삭제된 목록 |
| `DELETE /stocks/events/:id/cancel` | `inventory.stock.adjust` | 재고 조정 등 취소. 지금 경로 그대로 |
| `POST /inbound/cancel`, `/inbound/return`, `/purchase-orders/receipt-lines/:id/cancel` | `inventory.stock.operate` | 수량을 받는다 |

- `PATCH` 는 조회 때 받은 `lastEditId` 를 함께 보낸다. 그 사이 누가 고쳤으면 409 "다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요".
- 취소도 선택값 `lastEditId` 를 받는다(직접 입고, 발주 입고, 재고 기록). 목록의 줄마다 `lastEditId` 가 있다. 안 보내면 견주지 않고, `null` 은 "고친 적 없는 것을 봤다"는 뜻이다.
- 직접 입고 취소, 발주 입고 취소, 회송은 선택값 `expectedWarehouseId` 를 받는다. 줄을 잠근 뒤 지금 창고와 다르면 409 "이 입고는 다른 창고로 옮겨졌어요. 새로 불러온 뒤 다시 해 주세요".
- 원가 권한이 없으면 응답에서 `unitCost`·`amount`·금액 합계·내역의 단가 키를 아예 뺀다.
- 쓰는 동안 화면이 배포 순서(core → 관리자 웹 → 물류앱)로 섞이므로, 옛 화면이 읽는 필드(`cancelled`, `isReversal`)는 남기고 항상 false 로 준다.

## 6. 이슈에 없어 여기서 정한 것

- 선적 상자로 받은 입고는 `수정` 창에서 수량과 창고를 잠근다. 공급처·원가·메모만 고친다. 상자 수량과 어긋나기 때문이다.
- 발주 입고의 공급처를 고쳐도 발주서의 공급처는 바꾸지 않는다. 기록에만 남는다.
- 적치 줄과 회송 줄은 `보기`만 된다. 적치 취소는 지금처럼 당일만 되고, 지난 적치면 "적치한 날이 지나 물류앱에서 취소할 수 없어요. 재고 이동으로 옮겨 주세요"를 보여 준다.
- `입고 상세` 열은 시안에 없어 빠진다. 입고 줄을 누르면 지금처럼 입고 상세가 열린다.
- 공급처·창고 목록을 볼 권한이 없으면 그 칸은 잠기고 이름만 보인다.
- 옛 물류앱 화면 세 곳(입고내역·적치 대기·간편 입고)의 취소도 새 창 하나를 같이 쓴다.
