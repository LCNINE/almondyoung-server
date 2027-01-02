# 바코드 인쇄대기 목록 설계

## 1. 왜

입고·출고하면서 붙일 바코드 라벨을 그 자리에서 다 뽑기 어렵다. 다른 주문 화면과 같은 흐름으로, 라벨을 뽑을 옵션을 목록에 쌓아 두었다가 한 번에 인쇄한다.
물류 작업자는 물류앱에서, CS 관리자는 어드민 웹에서 같은 목록을 본다.

## 2. 범위

넣는 것

- 인쇄대기 목록 하나(창고·사람 구분 없이 테넌트에 하나)를 앱과 웹이 같이 쓴다.
- 쌓기
  - 앱 입고 창의 `바코드 인쇄대기 추가` 스위치 → 입고 수량만큼, 입고됨
  - 앱 출고 창의 같은 스위치 → 출고 수량만큼, 입고됨
  - 앱 재고 목록 `바코드 인쇄 > 인쇄대기에 추가` → 고른 옵션, 매수 지정(기본 1), 미입고
  - 웹 재고 현황 줄의 기능 메뉴 `인쇄대기에 추가` → 그 옵션, 매수 지정(기본 1), 미입고
- 목록: 매수 고치기, N장 전체적용, 선택삭제·전체삭제, 정렬(대기등록순·상품명순·공급처명순)
- 인쇄: 라벨 크기 1×3(30×10)·3×5(50×30). 앱은 라벨 프린터로 ZPL, 웹은 기존 라벨 미리보기로 브라우저 인쇄
- 인쇄 후 처리: 인쇄한 매수만큼 줄에서 빼고, 0이 되면 줄을 지운다
- 미입고 줄 인쇄 확인: 고른 줄에 미입고가 있으면 한 번 묻는다
- 미입고 줄 입고하기: 창고를 골라 매수만큼 입고하고 그 줄을 입고됨으로 바꾼다
- 엑셀 다운로드: 웹에만

빼는 것

- 인쇄 시작 위치, 다른옵션 다른페이지·다른줄 인쇄, 인쇄 템플릿 선택
- 우선 바코드 선택: 대표 바코드로 고정한다(기존 SKU 라벨과 같다)
- 작업구분(정상·반품·교환 등): 지금 입고 API 에 그런 구분이 없다. 미입고 입고하기는 간편 입고 한 가지로 한다
- 동시 인쇄 막기: 웹과 앱이 같은 줄을 거의 동시에 인쇄하면 라벨이 두 벌 나올 수 있다. 라벨이 남는 것뿐이라 막지 않는다(사용자 결정)

## 3. 화면

시안 캔버스: 바코드 인쇄대기 시안 (물류앱·어드민). 판 ①~⑤.

### 3-1. 여는 곳

메뉴에 따로 두지 않는다.

- 앱: 재고 현황 목록의 `바코드 인쇄` 메뉴에 `인쇄대기 목록 N` 항목을 두고, 재고 화면 위에 큰 창으로 연다(판 ①). N 은 대기 줄 수.
- 웹: 재고 현황 화면에 `인쇄대기 목록 N` 버튼을 두고 브라우저 새 창(`/inventory/label-queue`)으로 연다(판 ⑤).

### 3-2. 목록 칸

체크, 바코드번호(대표), 공급처, 상품명, 옵션, 입고여부(입고됨·미입고), 매수(고칠 수 있음), 삭제.
지운 SKU 의 줄은 목록에서 빼지 않고 인쇄에서 건너뛴다(아래 5-3).

### 3-3. 인쇄 버튼

`선택한 N줄 인쇄 · M장`. 고른 줄이 없으면 누를 수 없다.
화면 안내: `인쇄하면 인쇄한 줄은 목록에서 지워져요. 다시 뽑으려면 다시 넣어 주세요.`

### 3-4. 미입고 줄 인쇄 확인 (판 ④)

고른 줄에 미입고가 있으면 인쇄 전에 묻는다.

- 제목: `미입고 N줄은 인쇄하면 목록에서 사라져요. 먼저 입고할까요?`
- 미입고 줄 목록(상품명·옵션·매수)
- 안내: `입고는 매수만큼, <지금 고른 창고>로 해요.`
- 버튼: [취소] [입고 없이 인쇄] [입고하고 인쇄]
- [입고하고 인쇄]는 미입고 입고하기(5-4)를 먼저 하고, 바뀐 줄로 인쇄한다.

### 3-5. 미입고 줄 입고하기

목록 아래 칸. 창고 선택 + [미입고 N줄 입고하기]. 고른 줄 가운데 미입고만 입고한다. 고른 미입고가 없으면 누를 수 없다.
창고는 앱은 지금 작업 창고, 웹은 재고 현황에서 고른 창고로 시작한다.

### 3-6. 입출고 창 스위치 (판 ③)

지금 꺼져 있는 `바코드 인쇄대기 추가` 체크를 살린다. 켜고 저장하면 입고·출고가 끝난 뒤 그 수량만큼 입고됨으로 쌓는다.
켜 둔 값은 기기에 기억한다(다음 창에도 켜진 채로).
쌓기만 실패하면 입출고는 그대로 두고 `입고는 됐는데 인쇄대기에 못 넣었어요` 처럼 알린다.

## 4. 데이터

새 테이블은 `inventory.schema.ts` 가 아니라 새 스키마 파일 `apps/core/src/modules/inventory/label-queue/label-queue.schema.ts` 에 두고 `apps/core/drizzle.config.ts` 의 `schema` 목록에 더한다.
`inventory.schema.ts` 는 다른 브랜치 여럿이 고치는 중이라 겹치지 않게 하기 위해서다.

`label_queue_lines`

| 칸 | 타입 | 비고 |
|---|---|---|
| id | uuid pk | |
| sku_id | uuid not null | skus 참조 |
| received | boolean not null | 입고됨 true, 미입고 false |
| copies | integer not null | check copies > 0 |
| created_at | timestamptz not null default now() | 대기등록순 기준. 더할 때 안 바뀐다 |
| updated_at | timestamptz not null default now() | |

- unique (sku_id, received). 같은 옵션은 한 줄에 매수를 더하고, 입고됨과 미입고는 따로 둔다.
- 마이그레이션은 테이블 추가 하나(expand). 배포 순서는 migrate → deploy.

## 5. 서버 (core, inventory 모듈 `label-queue`)

라벨 그림·ZPL 은 새로 만들지 않는다. 기존 `POST /inventory/labels/skus` 가 그대로 만든다.
인쇄대기 API 는 목록 관리와 인쇄 뒤 빼기만 한다.

| 동작 | 경로 | 권한 |
|---|---|---|
| 목록 | `GET /inventory/label-queue?sort=created\|name\|supplier` | inventory.stock.read |
| 쌓기 | `POST /inventory/label-queue` `{items:[{skuId, copies, received}]}` | inventory.stock.read |
| 매수 고치기 | `PATCH /inventory/label-queue/:id` `{copies}` | inventory.stock.read |
| 삭제 | `POST /inventory/label-queue/delete` `{ids}` 또는 `{all:true}` | inventory.stock.read |
| 인쇄 뒤 빼기 | `POST /inventory/label-queue/consume` `{items:[{id, copies}]}` | inventory.stock.read |
| 미입고 입고하기 | `POST /inventory/label-queue/receive` `{ids, warehouseId}` | inventory.stock.operate |

새 권한 키는 만들지 않는다. 라벨 인쇄가 이미 `inventory.stock.read` 이고, 입고만 `inventory.stock.operate` 다.

### 5-1. 쌓기

`INSERT … ON CONFLICT (sku_id, received) DO UPDATE SET copies = copies + excluded.copies, updated_at = now()`.
copies 는 1 이상 정수. 한 줄의 매수는 기존 라벨 한 옵션 상한(`LABEL_MAX_COPIES`)을 넘지 않게 자른다. 없는 SKU 는 400.

### 5-2. 목록

줄 + 대표 바코드 + 상품명·옵션명 + 공급처명을 조인해 돌려준다. 정렬은 대기등록순(created_at), 상품명순, 공급처명순. 지운 SKU 줄은 `deleted: true` 로 표시한다.

### 5-3. 인쇄 흐름

1. 화면이 고른 줄로 기존 `POST /inventory/labels/skus` 를 부른다(`items:[{skuId, copies}]`, 앱 `format: zpl`, 웹 `png`).
2. 앱은 라벨 프린터로 보내기를 마친 뒤, 웹은 브라우저 인쇄 창이 닫힌 뒤 `consume` 을 부른다.
   - 앱에서 프린터가 없거나 보내기가 실패하면 `consume` 을 부르지 않는다. 줄이 그대로 남아 다시 뽑을 수 있다.
3. 묶음 결과의 `skipped`(바코드 없음·지운 SKU 등)에 든 옵션은 `consume` 에서 뺀다. 그 줄은 남는다.

`consume`: 받은 줄마다 한 트랜잭션에서 `copies = copies - 보낸 매수`, 그 뒤 `copies <= 0` 인 줄을 지운다.
- 화면에서 본 매수만 뺀다. 인쇄하는 사이에 같은 옵션이 더 쌓였으면 더해진 만큼은 남는다.
- 이미 지워진 줄은 조용히 건너뛴다. 두 곳이 동시에 인쇄해도 에러 없이 둘 다 인쇄되고 매수만 두 번 빠진다(0 아래로 안 내려간다).

### 5-4. 미입고 입고하기

한 트랜잭션에서

1. 받은 id 가운데 `received = false` 인 줄만 고른다(입고됨 줄·없는 줄은 건너뛴다).
2. 기존 간편 입고(`/inbound/simple` 이 쓰는 manager)로 그 창고에 sku 별 copies 만큼 입고한다. 메모는 `인쇄대기에서 입고`.
3. 각 줄을 입고됨으로 옮긴다. 같은 SKU 의 입고됨 줄이 있으면 매수를 더하고 미입고 줄은 지운다.

돌려주는 값: 입고한 줄 수, 바뀐 뒤의 줄 id 목록(3-4 의 [입고하고 인쇄]가 이 id 로 인쇄한다).
간편 입고 manager 가 바깥 트랜잭션을 받지 못하면 받도록 `tx?: DbTx` 를 더한다(ADR-0025).

## 6. 물류앱

- `src/stock/` 에 인쇄대기 창(`LabelQueueWindow`)을 더하고, 재고 목록 `바코드 인쇄` 메뉴에 `인쇄대기에 추가`·`인쇄대기 목록 N` 을 더한다.
- 인쇄는 기존 `usePrintLabels` 를 쓴다. 라벨 크기는 기존 기기 설정(`almondwms.skuLabelSize`)을 같이 쓴다.
- `IoDialog` 의 `바코드 인쇄대기 추가` 체크를 살린다.
- 인쇄대기 목록·대기 줄 수는 쿼리 키 `label-queue` 하나로 두고, 쌓기·인쇄·삭제·입고 뒤에 무효화한다.

## 7. 어드민 웹

- 새 페이지 `/inventory/label-queue`. 새 창으로 열린다. `RouteGuard screen` 과 `screen-access.ts` 에 경로를 더한다(권한 `inventory.stock.read`). 개인정보를 그리지 않으므로 `PII_SCREEN_NOT_SHOWN` 에 적는다.
- 스타일은 `list-styles.ts` (주문내역 목록과 같게).
- 인쇄는 기존 `features/inventory/labels` 의 PNG 미리보기·`print-labels` 를 불러 쓴다. 그 폴더 코드는 고치지 않는다(다른 작업자 작업 중).
- 엑셀은 화면 목록 그대로 `xlsx` 로 만든다(바코드번호·공급처명·상품명·옵션내용·입고여부·매수).
- 재고 현황 화면: `인쇄대기 목록 N` 버튼, 줄 기능 메뉴에 `인쇄대기에 추가`.
- 새 뮤테이션 훅은 `useX.permission` 을 선언한다(`mutation-guard.gate.spec.ts`).

## 8. 테스트

- core 통합(실 DB, `describeIfDb`)
  - 같은 SKU 같은 received 두 번 쌓으면 한 줄, 매수 합
  - 입고됨·미입고는 따로 두 줄
  - consume: 본 매수만 빠지고 더해진 매수는 남음, 0이면 줄 삭제, 지워진 줄 건너뜀, 같은 요청 두 번이면 0 아래로 안 내려감
  - receive: 미입고만 입고되고 원장에 입고 이벤트, 같은 SKU 입고됨 줄과 합쳐짐, 입고 실패 시 줄도 그대로
- 앱 vitest: 미입고 섞인 인쇄 시 확인 창, 프린터 실패 시 consume 안 부름, skipped 옵션 consume 에서 뺌, 입출고 스위치 켜면 저장 뒤 쌓기 호출
- 웹: 페이지 렌더, 인쇄 뒤 consume 호출, 권한 게이트 스펙 통과

## 9. 나눠 올리기

PR 은 base `feat/warehouse-shipper` 에 순서대로.

1. core: 스키마·마이그레이션·API·통합 스펙
2. 물류앱: 인쇄대기 창·재고 목록 메뉴·입출고 스위치
3. 어드민 웹: 인쇄대기 새 창 페이지·재고 현황 진입점
