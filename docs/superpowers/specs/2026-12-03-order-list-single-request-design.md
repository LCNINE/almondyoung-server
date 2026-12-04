# 주문 목록 한 번에 받기 설계 (주문내역 · 묶음정리)

작성 2026-12-03. 상태: 검토 대기.

## 1. 왜 하나

관리자 주문 화면 두 곳(`/order/history`, `/order/consolidation`)은 한 페이지(주문 50건)를 열 때 브라우저가 요청을 여러 번 나눠 보낸다. 정본은 `apps/admin-web/src/features/order/history/hooks/use-order-rows.ts` 와 두 화면의 `useOrderWorkView` 호출이다.

| 순서 | 요청 | 횟수 | 받는 곳 |
|---|---|---|---|
| 1 | `GET /sales-orders` (목록) | 1 | core |
| 2 | `GET /sales-orders/:id` (상세) | 주문마다 1 | core |
| 3 | 옵션 이름 묶음 조회 | 1 | core |
| 4 | `GET /admin/users/:id` (회원) | 회원마다 1 | user-service |
| 5 | `POST /sales-orders/work-view` (상자 정보) | 1, 1번이 끝난 뒤 | core |

문제는 세 가지다.

- **늦게 뜬다.** 나누기 버튼은 5번이 와야 그려진다. 5번은 1번이 끝나야 시작한다. 셀메이트는 서버가 표를 완성해 한 번에 준다.
- **상세 요청이 무겁다.** 2026-12-03 라이브 8시간(Grafana Tempo) 동안 `GET /sales-orders/:id` 는 Core 요청의 0.7%(422건)인데 Core 처리 시간의 10%(평균 1.3초)를 썼다. 상세 한 건이 쿼리를 10번 가까이 차례로 돌리고, 화면이 그걸 50개 동시에 보내 0.25 vCPU Core 에 쿼리 약 500개가 몰린다.
- **3초 재조회가 상세 50건을 다시 부른다.** 채널 취소 정산을 기다리는 주문이 페이지에 있으면 2번을 3초마다 반복한다(최대 2분).

## 2. 목표와 범위

**목표**
- 주문 화면 한 페이지에 Core 요청 1번, user-service 요청 1번. 나누기를 포함한 표가 한 번에 뜬다.
- 화면에 보이는 값과 동작은 지금과 같다.

**범위에 넣는 것**
- core: 목록 API 가 상세 화면용 값과 상자 정보를 함께 줄 수 있게 한다.
- user-service: 회원 여러 명을 한 번에 주는 API 를 만든다.
- admin-web: `use-order-rows.ts` 와 두 화면이 새 응답을 쓰게 한다.

**범위에 넣지 않는 것**
- 주문 상세 모달, 작업 기록 창처럼 주문 하나를 따로 여는 곳. 이들은 지금처럼 `GET /sales-orders/:id` 를 부른다. 업무 진행 기록 전체(`businessTimeline`)는 이들만 쓴다.
- 3번(옵션 이름 묶음 조회). 이미 1번 요청이다.
- 스토어프론트 상품 상세가 Core 시간의 56%를 쓰는 문제(`GET /masters/:id`). 별도 작업.

## 3. 화면이 상세 응답에서 실제로 쓰는 값

`use-order-rows.ts` 가 상세(`detail`)에서 꺼내는 값을 목록 응답과 비교했다.

| 값 | 목록 응답에 이미 있나 | 비고 |
|---|---|---|
| `shippingAddress`, `customerName`, `customerPhone`, `customerEmail`, `memo`, `customerId`, `channelOrderId`, `displayOrderNo`, `totalAmount`, `shippingFee`, `walletIntentId`, `salesChannel` | 있다 | 목록은 `sales_orders` 행 전체를 싣는다 |
| `lines`, `shipmentPhase`, `manualVendorName`, 줄의 `digitalPhase` | 있다 | 목록이 이미 여러 건으로 읽는다 |
| 줄의 `warehouseCancelPendingQty` | 없다 | 현장에서 상자가 빠지기를 기다리는 취소 수량 |
| `cancelRequest` | 없다 | 채널 취소 요청 최신 1건 |
| `businessTimeline` 중 환불 링크 | 없다 | 화면은 `refundOfTimeline` 으로 `relationName = 'cancellation_linked_wallet_refund'` 링크만 본다 |
| `workLogs` | 상세에도 없다 | 지금도 늘 빈 배열이다. 이번에 손대지 않는다 |

빠진 것은 세 가지뿐이다. 업무 진행 기록 전체를 여러 건 버전으로 만들 필요는 없다.

## 4. 설계

### 4-1. core: 목록 API 에 `include`

`GET /sales-orders` 에 `include` 쿼리를 더한다. 값은 쉼표 목록이다.

- `include=detail`: 각 주문에 다음을 싣는다.
  - `cancelRequest`: 지금 상세와 같은 모양(`toCancelRequestView`).
  - `refundLinks`: 그 주문의 `cancellation_linked_wallet_refund` 링크 전부. 상세의 `businessTimeline` 항목과 같은 모양이라 `refundOfTimeline` 을 그대로 쓴다.
  - `lines[].warehouseCancelPendingQty`.
- `include=work`: 응답 최상위에 `works: OrderWork[]` 를 싣는다. `POST /sales-orders/work-view` 와 같은 모양이다.
- 모르는 값은 무시한다. 재고 예정 입고 API(`stock-projection.controller.ts` 의 `include`)와 같은 규칙이다.
- `include` 가 없으면 응답은 지금과 한 글자도 다르지 않다. 다른 호출자(channel-adapter 등)는 영향이 없다.

**여러 건 읽기.** 지금 한 건씩 읽는 세 가지에 여러 건 버전을 만든다. 모두 `inArray(..., orderIds)` 한 번이다.

| 지금 (한 건) | 새로 (여러 건) |
|---|---|
| `ChannelCancelRequestReader.latestFor(id)` | `latestForOrders(ids)`: 주문마다 최신 1건(`DISTINCT ON (sales_order_id)`) |
| `loadWarehouseCancelPending(id)` | `loadWarehouseCancelPending(ids)`: 줄 id → 수량 |
| 상세의 `businessTimeline` 중 환불 링크 | `refundLinksFor(ids)`: `source_type = 'sales_order' AND source_id IN (...) AND relation_name = 'cancellation_linked_wallet_refund'`. 링크 앵커는 `sales-order-list-filter.ts` 의 환불 이슈 필터와 같다 |

단건 상세(`getOne`)도 앞의 두 개는 여러 건 버전을 `[id]` 로 부르게 바꿔 로직을 하나로 둔다. 상세의 `businessTimeline` 은 그대로 둔다.

**상자 정보.** `OrderWorkViewReader.forOrders(orderIds, trx)` 를 목록과 같은 트랜잭션에서 부른다. 같은 모듈이라 새 의존은 없다. work-view 의 100건 상한은 목록 `limit` 에 걸리지 않으니, `include=work` 일 때 `limit` 이 100을 넘으면 400 으로 거절한다.

**층 규칙.** 지금 목록은 `SalesOrdersService.list` 가 쿼리를 직접 돈다. 이번에 더하는 읽기는 Reader 에 둔다(`SalesOrderListDetailReader` 같은 이름 하나). 서비스는 `include` 에 따라 Reader 를 부르는 흐름만 갖는다.

**개인정보.** 목록 API 의 `@PiiResponse` 에 새 값 중 고객 개인정보가 있으면 경로를 더한다.
- `cancelRequest` 와 환불 링크 `metadata` 에 사유, 메모 같은 자유 입력이 있는지 구현 첫 단계에서 확인한다. 있으면 `data[].cancelRequest.<필드>`, `data[].refundLinks[].metadata.<필드>` 를 `text` 로 선언한다. 단건 상세 선언에도 없다면 상세와 같은 기준을 따른다.
- `works` 는 지금 work-view 도 개인정보가 없다(선언 없음). 그대로 둔다.
- 열람 기록은 지금 주문마다 1줄(페이지당 50줄)에서 응답마다 1줄(대상 주문 50건 포함)로 바뀐다. 기록 대상 상한(`PII_ACCESS_SUBJECT_CAP`)은 1000이라 한 페이지(주문 50건, 회원 50명)를 다 덮는다.
- 라이브는 `PII_REVEAL_REQUIRED` 를 켜지 않았다. 권한 있는 사람은 목록 응답에서도 원문을 받는다. 켜는 날에는 목록이 [보기] 없이 가려지므로, 그때 `reveal` 을 목록에 열지 정한다. 이번 범위 밖이고 문서에 남긴다.

### 4-2. user-service: 회원 여러 명 조회

`GET /admin/users/batch?ids=<id>,<id>,...` 를 `UsersController` 에 더한다.

- 응답: `{ users: [{ id, username, loginId, email, phoneNumber }] }`. 화면이 쓰는 네 값과 id 만 싣는다. 없는 id 는 빠진다.
- 상한 100명. 넘으면 400.
- 권한 `customer.profile.read`(단건과 같다). 클래스의 `@ServedTenantData` 를 그대로 받는다.
- `@PiiResponse`: `users[].username` name, `users[].email` email, `users[].phoneNumber` phone, 대상 `users[].id`(user). `scripts/security/pii-routes.ts` 에 한 줄 더한다.
- 층 규칙대로 컨트롤러는 위임만 하고 try/catch 를 두지 않는다. 읽기는 Reader 에 둔다.
- 라우트가 `:userId` 보다 위에 와야 `batch` 가 id 로 잡히지 않는다.

### 4-3. admin-web

`use-order-rows.ts`
- 목록 요청에 `include: 'detail,work'` 를 붙인다.
- 주문마다 보내던 상세 요청(2번)을 없앤다. `detail` 대신 목록 항목을 쓴다. 환불 상태는 `refundOfTimeline(item.refundLinks ?? [])`.
- 3초 재조회는 목록 쿼리로 옮긴다. 조건(`awaitsSettlementResult`)은 목록 항목으로 판단한다.
- `memoLoaded` 는 목록이 도착하면 참이다.
- 회원 조회를 `GET /admin/users/batch` 1번으로 바꾼다. 100명 넘으면 100명씩 나눈다.
- 응답의 `works` 는 `['sales-orders','work-view',ids]` 캐시에 넣는다(`queryClient.setQueryData`). ids 는 두 화면이 `useOrderWorkView` 에 넘기는 것과 같은 순서로 맞춘다. 키가 어긋나면 지금처럼 따로 요청하므로 깨지지 않는다.

`orderIds` 로 고른 주문만 읽는 갈래(묶음정리 나누기 창)는 지금 상세를 주문마다 부른다. 이것도 목록 API 를 `ids` 필터로 부르게 바꿀지는 구현 계획에서 정한다. 목록 필터에 `ids` 가 없으므로 더하면 core 변경이 늘어난다. 기본안은 그대로 둔다(한 창에 주문 몇 건뿐이다).

PII 화면 게이트: 두 화면이 더 이상 `GET /sales-orders/:id` 를 부르지 않으면 `pii-screens.gate.spec.ts` 가 표시(`RECIPIENT_MIXED`)와 경로를 다시 맞춰 보라고 할 수 있다. 상세 모달이 같은 화면 안에서 상세를 부르므로 표시는 그대로일 가능성이 크다. 게이트 결과대로 고친다.

## 5. 배포 순서

1. Core 와 user-service(lcnine-auth 배포)를 먼저. 새 파라미터와 새 라우트가 생기기만 한다.
2. AdminWeb.

순서가 바뀌면 옛 Core 가 `include` 를 모르는 값으로 400 을 낼 수 있다. DB 마이그레이션은 없다.

## 6. 테스트

- core
  - `include` 없으면 응답이 지금과 같다.
  - `include=detail` 의 `cancelRequest`·`warehouseCancelPendingQty`·환불 링크가 단건 상세에서 읽은 값과 같다(주문 여러 건으로).
  - `include=work` 의 `works` 가 `forOrders` 결과와 같다. `limit > 100` 이면 400.
  - 여러 건 Reader 는 통합 스펙(`describeIfDb`)으로 실제 DB 에서 본다.
- user-service
  - `batch` 가 없는 id 를 빼고 돌려준다. 100명 초과면 400. 라우트 분류·PII 가드 스펙 통과.
- admin-web
  - 목록 응답만으로 행이 그려지고 상세 요청이 나가지 않는다.
  - `works` 가 오면 work-view 요청이 나가지 않는다.
  - 정산 대기 주문이 있으면 목록을 다시 읽는다.
  - 회원 조회가 1번 나간다.
- 리뷰: 구현이 끝나면 Codex 서브에이전트가 리뷰한다.
- 배포 뒤: Tempo 로 `GET /sales-orders/:id` 호출 수가 줄었는지, 두 화면이 한 번에 뜨는지 본다.

## 7. 위험과 대응

| 위험 | 대응 |
|---|---|
| 목록 응답이 커진다 | 붙는 값은 주문당 취소 요청 1건, 환불 링크 몇 건, 상자 정보. 50건이면 수십 KB 수준. 배포 뒤 응답 크기를 본다 |
| 상세와 목록의 값이 갈린다 | 단건 상세도 같은 여러 건 Reader 를 쓴다(환불 링크 제외). 같은 값을 비교하는 스펙을 둔다 |
| 캐시 키가 어긋나 상자 정보를 두 번 받는다 | 기능은 그대로다. 요청 1번이 남을 뿐이다. 스펙으로 키를 맞춘다 |
