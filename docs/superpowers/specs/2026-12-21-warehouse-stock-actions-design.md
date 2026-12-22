# 물류앱 재고관리 화면 — 꺼진 기능 살리기 설계

작성 2026-12-21. 브랜치 `feat/warehouse-stock-actions` (base `feat/warehouse-shipper`, PR #1922 통합 브랜치).

## 목적

재고관리 화면(`native/warehouse-app/src/stock/`)에 자리만 있고 눌리지 않던 기능 중 서버에 기댈 곳이 있는 것을 동작시킨다. 창고 작업자가 목록에서 고른 상품·옵션의 위치·삭제·입고예정일·재고연동을 처리하고, 목록을 파일로 받고, 창고 전체 입출고 기록을 보고 취소할 수 있게 한다.

## 범위

포함:

1. 위치 칸을 실제 선반 기준으로 표시
2. 상품위치변경·옵션위치수정
3. 상품 삭제·옵션삭제
4. 입고예정일 설정
5. 재고연동사용·재고연동미사용
6. 엑셀 다운로드 — 물류앱에서 빼고 어드민 재고 현황으로 옮김(6절)
7. 옵션 [수정] (목록 줄과 옵션 내역 창)
8. 입출고 목록 화면(기간·구분·상품명 검색, 선택 취소)

제외(계속 꺼 둔다, 서버에 받을 자리가 없다): 입고·출고 창의 차수·바코드 인쇄대기 추가·작업처리여부, 바코드 인쇄 창의 양식·시작위치·창고.

## 원칙

- 같은 값을 쓰는 서버 경로를 둘로 만들지 않는다. 기존 API 로 되는 것은 기존 API 를 부른다. 새 API 는 입출고 목록 하나뿐이다(응답 모양이 기존 내역 API 와 달라서).
- 서버의 삭제 거절 규칙(재고 남음·쇼핑몰 연결·확정 예약)은 풀지 않는다.
- 여러 개를 처리하는 동작은 앱이 하나씩 부르고, 끝나면 같은 모양의 결과를 보여 준다: `N개 완료` + 실패한 옵션 이름과 이유. 다 끝나면 목록을 다시 불러온다.
- 화면 문구에 특수 인용부호를 쓰지 않는다. 설명 주석을 달지 않는다.

## 기능별 설계

### 1. 위치 칸

현재 by-group 의 `shelfPosition` 은 셀메이트에서 가져온 이름표(`sku_shelf_positions.position_code`)만 본다. 물류앱 작업대(`sku-field-capture.reader.ts` 의 `positionOf`)와 같은 규칙으로 바꾼다: 그 창고에 ON_HAND 수량이 0보다 큰 standard 로케이션이 있으면 그 코드(여럿이면 코드 오름차순 첫 번째), 없으면 이름표.

위치 검색(`searchBy=location`)도 같은 규칙을 따른다: 선반 코드 어느 것이든 맞으면 포함, 선반 재고가 없을 때만 이름표로 찾는다.

### 2. 상품위치변경·옵션위치수정

서버: 기존 `POST /movement/move` (권한 `inventory.stock.operate`). 줄마다 `rememberAsUsual: true` 를 보내지만, 평소 자리가 비어 있는 옵션만 새 선반을 평소 자리로 기억한다(서버 규칙).

옮길 재고의 출발지는 앱이 `useSkuWarehouseStock(skuId, warehouseId)` 의 `details` 에서 ON_HAND·수량 > 0 인 행으로 정한다.

창 흐름:

1. 새 선반 코드를 입력하거나 스캔한다. 코드로 로케이션을 찾지 못하면 저장하지 않고 `없는 위치예요`.
2. 옵션마다:
   - 선반 재고가 한 곳 → 그 수량 전부를 새 선반으로 옮긴다.
   - 여러 곳 → 창에 선반별 줄(현재 수량, 옮길 수량 입력, 기본값 전부)을 보여 주고 고른 만큼 옮긴다.
   - 없음 → 그 옵션은 건너뛰고 결과에 `옮길 재고가 없어요`.
   - 이미 새 선반에만 있음 → 건너뛰고 결과에 `이미 그 위치에 있어요`.
3. 한 번의 [변경하기] 가 `POST /movement/move` 한 번(모든 줄을 lines 로)이 된다. idempotencyKey 는 창을 열 때 하나 만든다.

상품위치변경은 고른 상품의 옵션 전부, 옵션위치수정은 고른 옵션만 대상이다.

### 3. 상품 삭제·옵션삭제

서버: 기존 `DELETE /inventory/skus/:id` (권한 `inventory.master.write`), 상품 그룹은 `DELETE /inventory/sku-groups/:id?requireEmpty=true`. `requireEmpty` 를 켜면 서버가 같은 트랜잭션에서 그룹을 잠그고 지우지 않은 옵션이 남아 있으면 409 `SKU_GROUP_NOT_EMPTY` 로 거절한다(확인 창을 띄운 뒤 그 상품에 옵션이 더해지거나 되살아난 경우). 끄면(기본, 어드민) 지금처럼 구성원을 풀고 그룹을 지운다.

1. 확인 창 `옵션 N개를 지울까요?` (상품 삭제면 `상품 N개(옵션 M개)를 지울까요?`).
2. 옵션을 하나씩 지운다. 409 는 서버 메시지로 이유를 보여 준다(재고가 남아 있어요 / 쇼핑몰 상품에 연결돼 있어요 / 주문 예약이 있어요).
3. 상품 삭제에서 그 상품의 옵션이 전부 지워졌을 때만 그룹을 지운다. 그룹이 없는 상품(`groupId` null)은 옵션 삭제로 끝난다. 그룹 삭제가 409 `SKU_GROUP_NOT_EMPTY` 면 결과 창 실패에 그 상품을 `옵션이 남아 있어 상품을 지우지 않았어요` 로 넣는다.

되살리기 화면은 만들지 않는다(서버 `PATCH /inventory/skus/:id/restore` 는 있다).

### 4. 입고예정일 설정

저장 위치는 판매 옵션(variant)의 정책(`sales_variant_policies.restock_date`, `restock_approximate`)이다. 손으로 넣은 날짜는 오늘 이후일 때 발주·입고 예정보다 먼저 쇼핑몰에 보이고, 재고가 0에서 양수가 되면 서버가 지운다.

서버 변경: by-group 응답의 옵션 줄(`StockSummaryGroupSkuDto`)에 `variantIds: string[]` 를 더한다(`product_variant_sku_links` → `product_matchings.variantId`, 중복 제거, 없으면 빈 배열). 필드 추가만이라 기존 호출에 영향이 없다.

앱:

1. 창: 날짜 입력, `대략적인 날짜` 체크, [날짜 지우기].
2. 고른 옵션들의 `variantIds` 를 모아 중복을 빼고, 판매 옵션마다 기존 `PUT /matchings/variants/:variantId/stock-policy` 를 `{ restockDate, restockApproximate }` 로 부른다(권한 `order.matching.write`, 역할은 `inventory.master.write` 와 같다).
3. `variantIds` 가 빈 옵션은 결과에 `쇼핑몰 상품에 연결 안 된 옵션이에요`.

### 5. 재고연동사용·재고연동미사용

서버: 기존 `PUT /inventory/skus/:id` `{ stockType }` (권한 `inventory.master.write`). 값이 바뀌면 서버가 판매 가능 수량을 다시 계산한다.

- 사용 → `physical`, 미사용 → `infinite`.
- `drop_shipped`·`consignment` 옵션은 건너뛰고 결과에 `직배송·위탁 옵션은 바꾸지 않았어요`.
- 목록에 보이는 값으로 건너뛰지 않고 고른 옵션 전부에 보낸다(목록 재조회가 실패하면 캐시가 옛 값이라서다). 서버는 같은 값이면 그대로 둔다.
- 목록 조회가 실패 상태면 상품·옵션 쓰기 메뉴를 끈다.

by-group 응답의 옵션 줄에 `stockType` 을 더한다(필드 추가).

### 6. 엑셀 다운로드 (물류앱에서 빼고 어드민으로 옮김)

물류앱에는 만들지 않는다. 메뉴는 꺼 둔다. 재고를 파일로 받는 일은 사무실 일이라 어드민 재고 현황(`/inventory/status`)에서 따로 한다. 물류앱에 파일 쓰기 권한(Tauri dialog·fs 플러그인)을 들이지 않기 위해서이기도 하다.

by-group 옵션 줄의 `barcodes: string[]` 는 남긴다. 어드민 엑셀이 쓴다.

### 7. 옵션 [수정]

서버: 기존 `PUT /inventory/skus/:id` `{ name }`, 바코드는 `POST /inventory/skus/:id/barcodes`·`DELETE /inventory/skus/:id/barcodes/:barcodeId`.

창: 옵션명, 바코드 목록(추가 입력칸 + 줄마다 삭제). 바코드 id 가 필요하므로 창을 열 때 기존 `GET /inventory/skus/:id` 로 옵션을 다시 읽는다. 목록 줄의 [수정] 과 옵션 내역 창의 [옵션 수정] 이 같은 창을 연다.

### 8. 입출고 목록

서버 신규: `GET /inventory/stocks/events` (권한 `inventory.stock.read`, 읽기 라우트 분류 스펙에 등록).

- 쿼리: `warehouseId`(필수), `from`·`to`(YYYY-MM-DD, KST 하루 경계, 필수, 시작일을 넣어 최대 92일, 시작일이 종료일보다 늦으면 400 `시작일이 종료일보다 늦어요`), `type`(`in`|`out`|`adjust`|`move`, 선택), `search`(상품명·옵션명 부분일치, 선택), `page`, `limit`(최대 100).
- 대상: 그 창고가 from 또는 to 인 `stock_events`. 최신순(`occurred_at desc, id desc`).
- 구분 매핑: `RECEIVE`→입고, `SHIP`→출고, `ADJUST_UP`·`ADJUST_DOWN`·`SCRAP`→조정, `MOVE`→이동.
- 응답 `{ data, total }`, 한 줄: `id, occurredAt, type, transitionType, skuId, skuName, groupName, locationCode, quantity(부호 있음: 들어오면 +, 나가면 −, 이동은 +), reason, actorId, cancelled(voidedByEventId 있음), isReversal(reversalOfEventId 있음)`.
- 작업자 이름은 core 에 없어(`stock_journals.actor_id` 만 있다) 화면은 `-` 를 보인다.
- 읽기 전용 쿼리는 reader 에 두고 `select().from().innerJoin()` 형태로 쓴다(Inventory 쿼리 규칙).

앱:

- 기간 기본값은 오늘. 구분(전체·입고·출고·조정·이동), 상품명 입력, [검색]. 20줄씩 쪽 나눔(`core/design/Pager`).
- 줄 체크 → [선택 취소] → 확인 창 → 줄마다 기존 `DELETE /inventory/stocks/events/:eventId/cancel` (권한 `inventory.stock.adjust`). 취소된 줄과 반대 기록 줄은 체크할 수 없다.
- 표의 칸은 지금 화면 그대로(일자, 구분, 상품명, 옵션명, 창고명, 입력구분, 작업구분, 수량, 작업자, 메모). 입력구분·작업구분은 이번에 채울 값이 없어 `-`.

## 테스트

- 앱: 기능마다 vitest + Testing Library(요청 경로·body, 결과 문구, 건너뛰기 규칙). `npx vitest run --maxWorkers=2 <바뀐 파일>`, 끝에 `npx tsc -b`.
- core: 새 events reader 의 구분 매핑·부호·취소 표시 단위 스펙, 컨트롤러 DTO 검증 스펙, by-group 의 `variantIds`·`stockType`·위치 규칙 스펙. `npm run type-check`, 바뀐 스펙만 `npx jest --maxWorkers=2`.
- 라우트 권한 분류(`route-classification.spec.ts`)가 새 라우트를 알고 있어야 한다.

## 배포

- core 변경은 by-group 옵션 줄 필드 추가(`variantIds`·`stockType`·`barcodes`), 위치 칸 규칙, 입출고 목록 읽기 라우트 하나, 그룹 삭제의 선택 쿼리 `requireEmpty`.
- core 에 `stock_events` 창고·시각 인덱스 마이그레이션(`apps/core/drizzle/20261221023515_add-stock-events-warehouse-time-indexes.sql`)이 있다. 추가만 하는 변경이라 migrate → deploy 순서로, 쓰기가 적은 시간에 돌린다.
- 순서: core → 물류앱(새 필드·새 API 를 부른다). 물류앱은 Tauri 플러그인 변화가 없고, 새 화면을 실으려면 새 빌드가 필요하다.

## 시안

시안 캔버스의 재고 화면에 새 창(위치변경, 입고예정일, 옵션 수정, 처리 결과)과 입출고 목록의 채워진 모습을 더한다. 코드와 같은 문구를 쓴다.
