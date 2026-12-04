# 셀메이트 송장번호 업로드 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CS 가 셀메이트 4-4 «선택 웹 수동발송» 엑셀을 어드민에 올리면 자사몰 주문에 송장이 붙고, 고객은 마이페이지 «배송 조회»를 눌러 뜨는 창에서 송장번호와 택배사 조회 링크를 본다.

**Architecture:** 셀메이트로 나간 상자는 WMS 송장(`waybills`, 상자당 활성 1개·상태기계)에 얹지 않는다. 주문 단위의 임시 표 `sellmate_waybills` 에 담고, WMS 출고가 시작되면 표·화면·창을 통째로 지운다. 고객 배송 조회는 인쇄 주문 송장을 덧붙이는 `buildPrintShipments` 와 같은 방식으로 이 표를 덧붙인다. 엑셀은 어드민 브라우저가 읽어 JSON 줄로 보낸다. core 는 미리보기·적용 두 라우트에서 같은 판정 함수를 쓴다.

**Tech Stack:** NestJS + Drizzle(core), Next.js + TanStack Query + SheetJS `xlsx`(admin-web, 이미 의존성), Next.js + next-intl(storefront)

**Spec:** 이 대화의 시안 https://claude.ai/artifact/3ZMfUzhjWGGneEDDuQZjXm (어드민 «송장번호 업로드», 고객 PC·태블릿·모바일 배송 조회 창). 예시 파일 `~/Downloads/아몬드영_발송파일_0_20261203_184006.xls`

## Global Constraints

- 엑셀 열: `주문번호`(`YYYYMMDD-{displayId}`), `송장번호`, `택배사`(`한진택배`·`로젠택배`·`대한통운` 실측). 줄은 상품 단위라 한 송장이 여러 줄이다 — (주문번호, 송장번호) 로 묶는다.
- 주문 찾기: `extractDisplayOrderNo`(`apps/core/src/modules/sales-order/utils/display-order-no.util.ts`) → `sales_orders.sales_channel = 'medusa' AND display_order_no = <번호>`.
- 택배사: `CARRIER_CODE_ALIASES`(`apps/core/src/modules/fulfillment/waybill/carrier/carrier-names.ts`) 로 코드화. `대한통운: 'CJ'` 별칭을 더한다.
- 주문 상태는 바꾸지 않는다(`sales_orders.status` 는 기존 `mark-shipped-from-csv.ts` 운영이 맡는다).
- 받는 분 이름은 응답에 싣지 않는다 — 고객 개인정보 라우트가 되지 않게(`@PiiResponse` 불필요). 시안의 «받는 분» 열은 뺀다.
- 화면 문구는 합니다체. 단, 이미 확정된 시안 문구는 그대로 둔다.
- 제목 옆 `?` 도움말: «WMS로 출고를 시작하면 이 화면은 없어집니다.» — 마우스 올리기·클릭·터치로 보인다.
- 지울 자리마다 한 줄 주석: `// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)` — core 모듈·표, admin 페이지·메뉴, storefront 창.
- 새 권한 키 `order.sellmate_waybill.write`(owners `core`·`admin-web`, grant `ADMIN`, requires `order.order.read`).
- 어드민 경로 `/order/waybill-upload`, 메뉴 «송장번호 업로드» 는 «주문/출고관리» 의 «주문내역 목록» 바로 위.
- jest·vitest 는 `--maxWorkers=2`, 바뀐 파일 스펙만.

## Review Focus

1. 같은 파일을 두 번 올림 → 두 번째는 전부 «변경 없음», 새 행 0. (Task 2 판정 스펙 + Task 3 적용 멱등 스펙)
2. 같은 송장번호가 다른 주문에 이미 붙어 있음 → 그 줄은 오류 `TRACKING_TAKEN`, 다른 줄은 붙는다. (Task 2)
3. 판매처가 자사몰이 아닌 주문번호(쿠팡 등 다른 채널의 같은 숫자) → 찾지 못함. 다른 채널 주문에 붙지 않는다. (Task 3 리더 조건 스펙)
4. 한 주문에 송장 2개 → 고객 창에 두 줄, 택배사 조회 링크가 각각. 기존 WMS 송장과 번호가 같으면 한 번만. (Task 4)
5. 엑셀이 아닌 파일·열이 다른 엑셀 → 어드민이 «셀메이트 발송파일이 아닙니다» 로 막고 서버를 부르지 않는다. (Task 5 파서 스펙)

---

### Task 1: 표 두 개 + 마이그레이션 + 택배사 별칭

**Files:**
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts` (`waybillLabelPrints` 아래)
- Modify: `apps/core/src/modules/fulfillment/waybill/carrier/carrier-names.ts` (`대한통운: 'CJ'`)
- Create: `apps/core/drizzle/<timestamp>_add-sellmate-waybills.sql` (+ `meta/`)

**Interfaces:**
- Produces: `sellmateWaybillUploads` — `id uuid pk`, `fileName varchar(255) not null`, `uploadedBy uuid null`, `uploadedByName varchar(100) null`, `orderCount int`, `waybillCount int`, `errorCount int`, `createdAt timestamptz default now()`.
- Produces: `sellmateWaybills` — `id uuid pk`, `salesOrderId uuid fk sales_orders restrict not null`, `carrier carrierEnum not null`, `trackingNo varchar(128) not null`, `uploadId uuid fk sellmate_waybill_uploads not null`, `createdAt`. 인덱스 `idx_sellmate_waybills_sales_order(sales_order_id)`, 유일 `uq_sellmate_waybills_tracking(tracking_no)` — 한 송장번호는 한 주문에만.
- 두 표 위에 Global Constraints 의 임시 주석.

- [ ] **Step 1:** 스키마 두 표 추가, 별칭 한 줄 추가.
- [ ] **Step 2:** `npm run db:generate:core -- --name add-sellmate-waybills` → SQL 이 CREATE TABLE 2·INDEX·FK 만인지 확인(DROP 없음).
- [ ] **Step 3:** 로컬 도커 core DB 에 적용(`npm run db:setup -- --stage dev --deployment lcnine-services`) 후 `\d sellmate_waybills` 로 표 확인.
- [ ] **Step 4:** `npm run type-check` 0.
- [ ] **Step 5:** 커밋(스키마 + SQL + meta 한 커밋).

### Task 2: 판정 규칙(순수 함수)

**Files:**
- Create: `apps/core/src/modules/sales-order/sellmate-waybill/sellmate-waybill.rules.ts`
- Test: `apps/core/src/modules/sales-order/sellmate-waybill/sellmate-waybill.rules.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type SellmateWaybillInputRow = { line: number; orderNo: string; carrier: string; trackingNo: string };
  export type SellmateWaybillErrorCode =
    | 'ORDER_NO_UNREADABLE' | 'ORDER_NOT_FOUND' | 'ORDER_CANCELLED'
    | 'TRACKING_MISSING' | 'CARRIER_UNKNOWN' | 'TRACKING_TAKEN';
  export type SellmateWaybillVerdict = 'attach' | 'unchanged' | 'error';
  export type SellmateWaybillJudgedRow = SellmateWaybillInputRow & {
    verdict: SellmateWaybillVerdict; error: SellmateWaybillErrorCode | null;
    salesOrderId: string | null; carrierCode: CarrierCode | null;
  };
  export type SellmateWaybillCounts = { orders: number; waybills: number; attach: number; unchanged: number; error: number };
  export type SellmateWaybillFacts = {
    ordersByDisplayNo: Map<string, { id: string; status: string }>;
    attachedByTrackingNo: Map<string, string>; // trackingNo → salesOrderId
  };
  export function judgeSellmateWaybillRows(rows: SellmateWaybillInputRow[], facts: SellmateWaybillFacts):
    { rows: SellmateWaybillJudgedRow[]; counts: SellmateWaybillCounts };
  ```
- 판정 순서: 송장번호 빈칸 → `TRACKING_MISSING` / 주문번호 못 읽음 → `ORDER_NO_UNREADABLE` / 없음 → `ORDER_NOT_FOUND` / `status === 'cancelled'` → `ORDER_CANCELLED` / 택배사 별칭 없음 → `CARRIER_UNKNOWN` / 같은 번호가 같은 주문에 있음 → `unchanged` / 다른 주문에 있음 → `TRACKING_TAKEN` / 그 밖 → `attach`.
- 같은 파일 안 (주문번호, 송장번호) 중복 줄은 첫 줄만 남긴다(어드민이 이미 묶지만 서버도 지킨다). 같은 파일 안에서 한 송장번호가 두 주문에 걸리면 둘째부터 `TRACKING_TAKEN`.
- `counts.orders` = attach·unchanged 줄의 서로 다른 주문 수, `counts.waybills` = 입력 줄 수(중복 제거 뒤).

- [ ] **Step 1: 실패하는 스펙** — `it('붙일 줄·변경 없음·오류 여섯 갈래를 가른다')`: 위 각 갈래마다 한 줄 + 기대 verdict/error. `it('같은 파일에서 한 번호가 두 주문에 걸리면 둘째가 TRACKING_TAKEN')`. `it('대한통운은 CJ 로 읽는다')`. `it('counts 는 중복 줄을 빼고 센다')` — 입력 3줄(1줄 중복) → `waybills: 2`.
- [ ] **Step 2:** `npx jest apps/core/src/modules/sales-order/sellmate-waybill --maxWorkers=2` → FAIL(모듈 없음).
- [ ] **Step 3:** 구현. 주문번호 해석은 `extractDisplayOrderNo`, 택배사는 `CARRIER_CODE_ALIASES` + `CARRIER_NAME_BY_CODE` 키.
- [ ] **Step 4:** 같은 명령 PASS.
- [ ] **Step 5:** 커밋.

### Task 3: core 어드민 API(미리보기·적용·올린 기록)

**Files:**
- Create: `apps/core/src/modules/sales-order/sellmate-waybill/sellmate-waybill.reader.ts` — 사실 읽기
- Create: `.../sellmate-waybill.manager.ts` — 적용(트랜잭션: 다시 판정 → insert … on conflict do nothing → 기록 1행)
- Create: `.../sellmate-waybill.service.ts`, `.../sellmate-waybill.controller.ts`, `.../dto/sellmate-waybill.dto.ts`
- Test: `.../sellmate-waybill.manager.integration.spec.ts` (`describeIfDb`)
- Modify: `apps/core/src/modules/sales-order/sales-order.module.ts` (컨트롤러·프로바이더 등록)
- Modify: `libs/authorization/src/permissions/permission-catalog.ts` (`order.sellmate_waybill.write`, «셀메이트 송장 올리기», «셀메이트 발송파일로 자사몰 주문에 송장을 붙인다»)

**Interfaces:**
- Consumes: Task 2 의 `judgeSellmateWaybillRows`, Task 1 의 두 표.
- Produces (HTTP, 컨트롤러 `@Controller('sellmate-waybills')`):
  - `POST /sellmate-waybills/preview` `@RequirePermission('order.sellmate_waybill.write')` body `{ fileName: string; rows: SellmateWaybillInputRow[] }`(rows 1~5000) → `{ counts: SellmateWaybillCounts; rows: Array<{ line; orderNo; carrier; trackingNo; verdict; error }> }` — 오류 줄이 앞.
  - `POST /sellmate-waybills/apply` 같은 body → `{ uploadId: string; counts: SellmateWaybillCounts }`.
  - `GET /sellmate-waybills/uploads` `@RequirePermission('order.order.read')` → `Array<{ id; fileName; uploadedByName: string | null; orderCount; waybillCount; errorCount; createdAt }>` 최근 20개.
- `SellmateWaybillReader.loadFacts(rows, tx?): Promise<SellmateWaybillFacts>` — 주문은 `sales_channel = 'medusa'` 와 `display_order_no IN (...)` 만, 붙은 송장은 `tracking_no IN (...)` 만.
- 올린 사람 이름은 `actorNameOf(user)`(`manual-order-input/manual-order-actor.ts`), id 는 `user.userId`.

- [ ] **Step 1: 실패하는 통합 스펙** — `it('적용하면 attach 줄만 들어가고 기록 1행이 남는다')`, `it('같은 rows 로 두 번 적용하면 둘째는 attach 0, unchanged 전부')`, `it('다른 채널의 같은 display_order_no 주문은 찾지 못한다')` — 시드: medusa 주문 `display_order_no='8036'`, coupang 주문 `display_order_no='8037'`.
- [ ] **Step 2:** `REQUIRE_CORE_DB=1 dotenv -e apps/core/.env -- npx jest sellmate-waybill.manager.integration --maxWorkers=2` → FAIL.
- [ ] **Step 3:** reader·manager·service·controller·DTO(class-validator, `@ValidateNested({ each: true })`, `@ArrayMaxSize(5000)`)·모듈 등록·권한 키.
- [ ] **Step 4:** 통합 스펙 PASS, `npx jest route-classification permission-dependencies --maxWorkers=2` PASS, `npm run type-check` 0.
- [ ] **Step 5:** 커밋.

### Task 4: 고객 배송 조회에 셀메이트 송장 덧붙이기

**Files:**
- Modify: `apps/core/src/modules/sales-order/services/store-sales-orders.service.ts` (`buildTrackingView`)
- Test: `apps/core/src/modules/sales-order/services/store-sales-orders.service.spec.ts`

**Interfaces:**
- Produces: `function buildSellmateShipments(rows: Array<{ id: string; carrier: string; trackingNo: string; createdAt: Date }>): StoreShipmentDto[]` — `buildPrintShipments` 옆. `shipmentId: null`, `fulfillmentOrderId: row.id`, `fulfillmentOrderIds: [row.id]`, `carrierName: CARRIER_NAMES[carrier]`, `trackingUrl: buildTrackingUrl(...)`, `status: 'shipping'`, `shippedAt: row.createdAt`, 나머지 빈 배열·null.
- `buildTrackingView` 의 두 반환 지점(FO 없음·있음) 모두에서 `allShipments` 에 덧붙이되, 이미 있는 `trackingNumber` 는 건너뛴다.

- [ ] **Step 1: 실패하는 스펙** — `it('셀메이트 송장 2개면 shipments 에 두 줄, 각자 조회 링크')`(한진 `537995363920` → hanjin URL, 로젠 `45731120061` → ilogen URL), `it('WMS 송장과 번호가 같으면 한 번만')`.
- [ ] **Step 2:** FAIL 확인.
- [ ] **Step 3:** 구현 + 함수 위 임시 주석.
- [ ] **Step 4:** PASS, type-check 0.
- [ ] **Step 5:** 커밋.

### Task 5: 어드민 «송장번호 업로드» 화면

**Files:**
- Create: `apps/admin-web/src/features/order/waybill-upload/lib/parse-sellmate-ship-file.ts`
- Test: `apps/admin-web/src/features/order/waybill-upload/lib/parse-sellmate-ship-file.spec.ts`
- Create: `apps/admin-web/src/features/order/waybill-upload/lib/waybill-upload-text.ts` (오류 코드 → 문구)
- Create: `apps/admin-web/src/features/order/waybill-upload/template/index.tsx`
- Create: `apps/admin-web/src/app/(admin)/order/waybill-upload/page.tsx` (`order/history/page.tsx` 와 같은 꼴)
- Modify: `apps/admin-web/src/lib/services/orders/*` — `orders.sellmateWaybills.{preview,apply,uploads}` + `usePreviewSellmateWaybills`·`useApplySellmateWaybills`(`.permission = ['order.sellmate_waybill.write']`)·`useSellmateWaybillUploads`
- Modify: `apps/admin-web/src/lib/utils/menu.ts`, `apps/admin-web/src/lib/auth/screen-access.ts`(`'/order/waybill-upload': any('order.sellmate_waybill.write')`), `apps/admin-web/src/lib/pii/pii-screens.ts`(`PII_SCREEN_NOT_SHOWN` 에 «주문번호·송장번호만 보인다»)

**Interfaces:**
- Produces: `parseSellmateShipFile(buf: ArrayBuffer): { ok: true; rows: SellmateWaybillInputRow[] } | { ok: false; message: string }` — 첫 시트, 머리줄에 `주문번호`·`송장번호`·`택배사` 가 없으면 `{ ok:false, message:'셀메이트 발송파일이 아닙니다' }`. `line` 은 엑셀 행 번호(머리줄 1 → 첫 데이터 2). (주문번호, 송장번호) 로 묶어 첫 줄만.
- 화면 = 시안 그대로: 제목 + `?` 도움말, «셀메이트에서 엑셀 받는 법» 3줄, «1. 파일 올리기»(끌어 놓기·클릭, `.xls,.xlsx`) → 미리보기 → 적용, «2. 미리보기»(숫자 4칸 + 표: 행·주문번호·판정·오류·택배사·송장번호, 오류 줄 빨간 바탕 `bg-red-50` 위로), 적용 결과 알림 «주문 N건에 송장 M개를 붙였습니다.» + «주문내역 목록에서 보기», «올린 기록» 표.
- 판정 문구: attach «붙임», unchanged «변경 없음», error «오류». 오류 문구: `ORDER_NO_UNREADABLE` «주문번호를 읽을 수 없습니다», `ORDER_NOT_FOUND` «우리 주문에서 찾을 수 없습니다», `ORDER_CANCELLED` «취소된 주문입니다», `TRACKING_MISSING` «송장번호가 없습니다», `CARRIER_UNKNOWN` «모르는 택배사입니다», `TRACKING_TAKEN` «다른 주문에 이미 붙은 송장번호입니다».
- 파일을 바꾸면 미리보기·적용 결과를 비운다. 적용은 미리보기 뒤에만 켜진다.

- [ ] **Step 1: 실패하는 스펙** — `it('예시 머리줄의 상품 줄 3개(같은 송장)를 한 줄로 묶는다')`, `it('한 주문 송장 2개는 두 줄')`, `it('열이 다르면 셀메이트 발송파일이 아닙니다')` — 워크북은 `XLSX.utils.aoa_to_sheet` 로 스펙 안에서 만든다.
- [ ] **Step 2:** `npm run test:admin-web -- parse-sellmate-ship-file` → FAIL.
- [ ] **Step 3:** 파서·문구·훅·템플릿·페이지·메뉴·화면 권한·PII 표시 구현. 페이지·메뉴 항목 위 임시 주석.
- [ ] **Step 4:** 파서 스펙 PASS, `npm run test:admin-web -- screen-access.gate mutation-guard.gate pii-screens.gate` PASS, `npm run type-check` 0.
- [ ] **Step 5:** 로컬 core·admin(빌드 모드)로 예시 파일을 실제로 올려 미리보기→적용→기록까지 눌러 본다.
- [ ] **Step 6:** 커밋.

### Task 6: 고객 «배송 조회» 창(storefront)

**Files:**
- Create: `web/almondyoung-storefront/src/components/orders/order-card/tracking-dialog.tsx`
- Modify: `web/almondyoung-storefront/src/components/orders/order-card/order-actions.tsx` (`track` 액션: `href` → `onClick` 으로 창 열기)
- Modify: `web/almondyoung-storefront/src/i18n/messages/{ko,en,ja}/mypage.json` (`mypage.order.delivery` 아래 창 문구)

**Interfaces:**
- Consumes: `getOrderTrackingByMedusaId(medusaOrderId)`(`src/lib/api/orders/store-orders.ts`, 서버 액션), 기존 `CopyButton` 과 같은 복사 동작.
- Produces: `TrackingDialog({ orderId, open, onOpenChange }: { orderId: string; open: boolean; onOpenChange: (open: boolean) => void })` — 열릴 때 조회. 송장마다 택배사·송장번호·복사, 버튼 «{택배사}에서 배송 조회»(`trackingUrl` 새 탭, 없으면 버튼 숨김). 송장이 없으면 «아직 송장번호가 없습니다». 시안의 PC·태블릿·모바일 생김새(모바일은 아래에서 올라오는 시트가 아니라 같은 가운데 창).
- `order-actions.tsx` 의 `track` 액션 위 주석: `// 임시: WMS 출고가 시작되면 /mypage/order/track 화면으로 되돌린다`.

- [ ] **Step 1:** 창 구현, 액션 연결, 번역 세 언어.
- [ ] **Step 2:** `(cd web/almondyoung-storefront && npx tsc --noEmit && npm run build)` 통과.
- [ ] **Step 3:** 로컬 스토어프론트에서 Task 3 로 송장을 붙인 주문의 마이페이지 주문 목록 → 배송 조회 → 창·복사·택배사 링크를 PC·모바일 폭에서 눌러 본다.
- [ ] **Step 4:** 커밋.
