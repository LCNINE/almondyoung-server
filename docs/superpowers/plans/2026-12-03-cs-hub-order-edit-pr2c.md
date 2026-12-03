# CS 허브 · 주문 편집 관문 — PR2c 실행 계획 (보낼 것 더하기 · 더한 줄의 돈 없는 취소)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CS 가 주문 하나에 «돈 없이 더 보낼 것»(누락·파손 재발송, 샘플, 서비스)을 관문 편집 한 번으로 더하고 — 같은 판매주문의 0원 줄 + 새 작성 중 상자 — 잘못 더한 줄은 채널과 상관없이 돈 없이 뺄 수 있게 한다. 셀메이트의 «※상품누락※»·«※샘플발송※» 가짜 판매처를 대신한다(설계 G5).

**Architecture:** `sales_order_lines` 에 nullable 칸 둘(사유 `extra_send_reason`, 원래 줄 `resend_of_line_id`)을 더하고, «교환 줄이면» 거르던 판정을 «core 가 더한 줄»(교환 표시 또는 사유) 술어 한 벌로 넓힌다. 편집 «보낼 것 더하기»는 트랜잭션 처리기다 — 판매주문 쪽 생성기(`ExtraSendLineCreator`)가 0원 줄과 굳은 구성을 쓰고, 출고 쪽 `ExchangeShipmentOpener` 가 FO 항목·작성 중 상자를 연다. 더한 줄만 고른 운영자 취소는 K7 이 «돈 없는 취소»로 core 에서 바로 처리한다(채널 요청·환불 기록 없음). 더한 줄은 주문을 따른다 — 전체 취소면 함께 취소된다.

**Tech Stack:** NestJS 11, Drizzle(postgres.js, drizzle-kit generate), Jest(ts-jest, 통합 스펙은 `describeIfDb`), class-validator/class-transformer.

**Spec:** `docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md` (이하 «설계») §5.3·§5.4 «보낼 것 더하기»·§6·§7·§8. 실행자는 PR2b 계획 `docs/superpowers/plans/2026-12-02-cs-hub-order-edit-pr2b.md` 의 Global Constraints 와 PR2a 계획 §0 «PR2c 착수 때 고칠 «교환 줄» 판정 자리»를 먼저 읽는다. 바탕 코드는 `apps/core/src/modules/order-edit/`(PR1·2a·2b, 처리기 열하나).

---

## 0. 이 PR 이 정하는 것 (조사·사용자 결정 2026-12-03)

- **사용자 결정 ①: 샘플·서비스는 주문에 없는 상품도 보낸다(상품 검색으로 고른 품목).** 재발송(누락·파손)은 이 주문의 줄을 고르고 그 줄의 굳은 구성을 복사한다(교환과 같은 길). 샘플·서비스는 품목(`variantId`)을 받아 그 순간의 상품매칭으로 구성을 굳히고(`ProductSkuMappingService.getByVariant` → `resolveLineComposition` → `LineCompositionManager.freezeFromMatching`), 상품명은 catalog 의 품목 이름에서 읽는다(Task 5 의 catalog 리더 — 관문은 다른 BC 표를 직접 읽지 않는다).
- **사용자 결정 ②: 더한 줄은 주문을 따르고, 더한 줄만 빼는 것은 «돈 없는 취소».** 전체 취소면 더한 줄도 함께 취소된다 — `sales-orders.service.ts` 의 `isExchangeLine` 은 **교환 줄만** 그대로 둔다(넓히지 않는다). 운영자가 **더한 줄만** 고른 취소는 채널과 상관없이(자사몰·마켓 포함) core 에서 바로 취소하고 채널 요청·환불 기록을 만들지 않는다(0원). 지금은 자사몰이면 Medusa 에 일부 취소를 보내다 «채널 줄 번호 없음»으로 거절되고, 수기 주문이면 0원인데 «환불 결정 대기» 링크가 생긴다.
- **«core 가 더한 줄» 술어는 한 벌이다** — `apps/core/src/modules/sales-order/lines/core-added-line.ts` 의 `isCoreAddedLine`(TS)·`coreAddedLineSql`(SQL). 넓힐 판정 자리(조사로 다섯 → 여덟):
  1. `fulfillment/services/external-line-identity.ts` `isUntrustedExternalLine` — 부르는 곳 둘도 새 칸을 골라야 한다: `fulfillment/outbound-preparation/needs-info.ts`(출고 준비 사유), `fulfillment/services/shipment-planning.service.ts` 의 원시 SQL(`exchange_return_line_id::text AS "exchangeReturnLineId"` 근처, 상자 확정)
  2. `fulfillment/services/dispatch-effects.ts` `loadEventLineIdentities` — 채널 품목 번호를 요구하지 않고, 채널 발송 이벤트 줄에 싣지 않으며, 고객 알림·v1 완료 투영의 주문 신원에만 쓴다(교환 줄과 같게)
  3. `fulfillment/services/sellmate-handed-over-shipments.ts` `sellmateLineSql`·`loadSellmateLinesOf` — 더한 줄은 넘긴 주문이어도 앱이 보낸다. 두 정의는 `allocation-order.sql.integration.spec.ts` 가 견준다
  4. `sales-order/channel-order-change/channel-order-diff.ts` `channelLinesOnly`·`removesAllLines` — 리더 `channel-order-change.reader.ts`·타입 `channel-order-change.types.ts` 도 새 칸을 싣는다
  5. `sales-orders.service.ts` `isExchangeLine` — **바꾸지 않는다**(결정 ②). 주석에 «더한 줄(보낼 것 더하기)은 취소 대상이다 — 주문을 따른다» 한 줄
- **0원 줄을 «교환»으로 읽는 곳(설계 §7) — 없다.** 교환은 언제나 `exchange_return_line_id` 로 가린다(`grep -rn "unitPrice: 0\|unit_price = 0"` → 교환 줄 생성 한 곳). admin-web·analytics·medusa·channel-adapter 는 그 칸을 읽지 않는다. 교환 줄과 같게 다뤄지는 곳(바꾸지 않음, PR 본문 «알려진 한계»): 재고 보충 수요(`demand-series.writer.ts`)가 더한 줄을 원래 주문일 수요로 센다 · 마이페이지의 반품 가능 소포(`readParcelClaimEligibility`)가 더한 줄의 배송완료 몫을 센다 · 줄 상태 투영(#1247)은 채널 품목 번호 없는 줄을 건너뛴다(그대로 안전).
- **새 상자의 받는 분 = 그 주문 줄이 담긴 상자 중 취소되지 않은 가장 최근 상자**(`created_at desc, id desc`)의 `recipientSnapshot`·`entrancePassword`. 없으면 주문서 주소 + `selectEntrancePassword([{ orderDate, entrancePassword }])`(교환 열기와 같은 대체). PR2a 의 배송지 편집이 상자만 바꾸기 때문이다.
- **FO 없는 주문·창고 없는 FO·직배 SKU 는 미리보기에서 거절한다** — opener 의 `Error`(500)·영어 400 에 닿지 않게. 직배 SKU 를 기존 FO 에 더하는 길은 코드에 없다(v1 거절).
- **잠금 순서:** 처리기 적용은 관문 트랜잭션 안에서 ① 판매주문 행 `FOR UPDATE`(생성기, opener 의 전제 «부르는 쪽이 판매주문을 잠근 트랜잭션») ② opener 의 FO `FOR UPDATE` ③ 맞추기(`withAllocationLocks`) 한 번. 한 편집에 맞추기가 한 번뿐이라 설계 §7 의 «둘 이상 부르는 교착»은 없다.
- **가드(`grep -rn "guard.spec" apps/core/src/modules/{sales-order,fulfillment}` 로 찾음) 중 이번 범위에 닿는 것** — 허용 목록은 늘리지 않는다:
  - `sales-order/order-cancellation/order-cancellation.guard.spec.ts` — 커널 파일은 DbService 의 `db` 를 직접 쓰지 않는다(읽기는 `OrderCancellationReader`), Wallet 을 모른다, **취소 경로에 채널 이름 리터럴이 없다**, `planCancellation` 호출자는 그대로, 판매주문 코드는 출고 표를 쓰지 않는다(생성기는 `sales_order_lines`·구성만 쓴다)
  - `sales-order/cancellation-record/cancellation-write.guard.spec.ts`·`sales-order/cancellation-refund/wallet-refund-callers.guard.spec.ts` — 새 쓰기·호출자 없음(돈 없는 취소는 `SalesOrdersService.cancel` 에 `walletRefund` 를 넘기지 않을 뿐)
  - `sales-order/line-quantities/line-quantity-read.guard.spec.ts` — 취소 줄 표를 직접 읽지 않는다(재발송 상한은 `sales_order_lines.quantity`)
  - `fulfillment/stock-allocation/allocation-wiring.guard.spec.ts` — 새 `insert(fulfillmentOrderItems)` 자리 없음(opener 그대로)

| PR | 범위 | 마이그 | 배포 조건 |
|---|---|---|---|
| **PR2c (이 문서)** | 칸 둘 · 술어 넓히기 · K7 돈 없는 취소 · 편집 «보낼 것 더하기» · 취소 편집의 더한 줄 갈래 | expand(칸 둘·CHECK·부분 인덱스) | **`migrate → deploy`**(새 코드가 새 칸을 읽는다). PR2a·2b 와 같은 배포여도 된다(화면 없음, 휴면) |

---

## Global Constraints

PR2b 계획의 Global Constraints 전부(계층 · 트랜잭션 전파 · 쿼리 규칙 · 멱등 · `describeIfDb` 롤백형 통합 스펙 · 게이트 · 한국어 문구 · 개인정보를 기록·응답에 넣지 않음 · 커밋 끝줄 · 커널 거절 매핑 · `formatWon`)를 따른다. 다만 «커널은 고치지 않는다»는 이번엔 **K7 `OrderCancellation`·`OrderCancellationReader`·`order-cancellation.types.ts` 만** 예외다(Task 4). 추가·구체화:

- **술어는 `core-added-line.ts` 한 벌만 쓴다.** 판정 자리에서 `exchangeReturnLineId === null`·`exchange_return_line_id IS NOT NULL` 을 «교환 줄인가»가 아니라 «core 가 더한 줄인가»의 뜻으로 쓰던 곳은 전부 술어로 바꾼다. 교환에만 해당하는 곳(교환 열기·정산·`isExchangeLine`)은 그대로.
- **마이그는 생성한다 — 손으로 쓰지 않는다:** `npm run db:generate:core -- --name add-extra-send-line-columns`. 스키마+SQL+meta 한 커밋. 생성 SQL 이 ADD COLUMN 둘(nullable, default 없음 — 메타데이터만) + FK + CHECK + 부분 인덱스인지 본다. CHECK·인덱스는 표를 한 번 훑는다 — PR 본문 «배포 전»에 테넌트 core DB 마다 `SELECT count(*) FROM sales_order_lines` 를 적게 한다.
- **관문은 판매주문 줄·구성을 직접 쓰지 않는다** — `ExtraSendLineCreator`(sales-order) 만 `sales_order_lines` 에 넣고, 구성은 `LineCompositionManager`(`copyFrozen`·`freezeFromMatching`)만 쓴다. 출고 표는 opener 만 쓴다.
- **관문은 catalog 표를 직접 읽지 않는다** — Task 5 리더를 `CatalogModule` 이 export 하고 관문이 주입받는다. `DbService<MergedSchema>` 를 새로 늘리지 않는다(리더는 catalog 의 `DbService`, 호출자 tx 는 `AnyTx` 로 받는다).
- **«돈 없는 취소»는 운영자 요청이고 줄이 모두 더한 줄일 때만이다.** 고객 요청·전체 취소·섞인 고르기는 지금 경로 그대로.
- 통합 스펙 실행(스크래치 DB `core_order_edit_scratch` — Task 1 의 새 마이그를 먼저 적용):
  ```bash
  export SCRATCH=postgresql://postgres:postgres@localhost:5432/core_order_edit_scratch
  DATABASE_URL=$SCRATCH npx drizzle-kit migrate --config apps/core/drizzle.config.ts
  DATABASE_URL=$SCRATCH npx jest --runInBand --runTestsByPath <스펙 경로>
  ```
- 로컬 E2E 스택(:9092)이 떠 있으면 전체 `npx jest`·core 부팅을 하지 않는다(메모리 규칙) — 태스크마다 바뀐 스펙 + `npm run type-check` 까지.

## Review Focus

1. **자사몰 주문에 누락 재발송을 더하고 그 상자를 발송한다.** 기대: `SHIPMENT_EVENT_IDENTITY_MISSING` 없이 발송, 채널 발송 이벤트(`ShipmentShipped.orders[].lines`)에 더한 줄이 없고, 고객 발송 알림(`SalesOrderShipmentDispatched`)은 그 주문으로 나간다. → Task 2 «dispatches a core-added line without channel identity».
2. **더한 줄이 있는 자사몰 주문이 다시 수집된다(`OrderModified` 대조).** 기대: `LINE_IDENTITY_MISSING`·수량 정정 0, 채널 줄을 다 지운 변경은 «전 라인 제거»로 읽힌다. → Task 3 «ignores a core-added line in the channel diff», «removes all lines when only core-added lines remain».
3. **자사몰 주문의 더한 줄만 취소한다, 같은 키로 한 번 더 보낸다.** 기대: 채널 취소 요청 행 0, 환불 링크 0, 그 줄의 FO 항목 취소, 응답 `refund.refundStatus 'not_required'`, 두 번째는 `replayed`. → Task 4 «cancels only core-added lines without money on a medusa order», «replays a money-free cancel».
4. **발송 전 주문을 전체 취소한다(샘플을 더해 둔 상태).** 기대: 더한 줄도 함께 취소돼 샘플 상자가 남아 나가지 않는다. → Task 4 «takes core-added lines along in a full cancel».
5. **배송지를 상자에서만 바꾼 주문(셀메이트에 넘긴 주문 포함)에 보낼 것을 더한다.** 기대: 새 상자 받는 분 = 바뀐 상자 주소(주문서 주소 아님), 새 상자 줄은 셀메이트 줄로 읽히지 않는다. → Task 7 «uses the latest box address», Task 2 «does not treat a core-added line of a handed-over order as Sellmate's».

---

## 파일 구조 (PR2c)

```
apps/core/src/modules/inventory/schema/inventory.schema.ts          # sales_order_lines 칸 둘 + CHECK + 부분 인덱스
apps/core/drizzle/<timestamp>_add-extra-send-line-columns.sql (+ meta)
apps/core/src/modules/sales-order/lines/core-added-line.ts           # EXTRA_SEND_REASONS · isCoreAddedLine · coreAddedLineSql
apps/core/src/modules/fulfillment/services/external-line-identity.ts · dispatch-effects.ts · sellmate-handed-over-shipments.ts · shipment-planning.service.ts
apps/core/src/modules/fulfillment/outbound-preparation/needs-info.ts
apps/core/src/modules/sales-order/channel-order-change/channel-order-diff.ts · channel-order-change.reader.ts · channel-order-change.types.ts
apps/core/src/modules/sales-order/order-cancellation/order-cancellation.ts · order-cancellation.reader.ts · order-cancellation.types.ts
apps/core/src/modules/catalog/core/products/variant-display-name.reader.ts   # 품목 이름 (catalog 소유)
apps/core/src/modules/sales-order/extra-send/extra-send-line.creator.ts      # 0원 줄 + 구성
apps/core/src/modules/order-edit/handlers/send-extra.handler.ts              # 편집 «보낼 것 더하기»
apps/core/src/modules/order-edit/handlers/cancel.handler.ts · cancel-effects.ts   # 'free' 갈래
apps/core/src/modules/order-edit/order-edit.types.ts · order-edit-target.reader.ts · dto/order-edit.dto.ts · order-edit.module.ts
apps/core/src/modules/sales-order/amendments/operator-edit-delta.ts           # extra_send 델타
docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md                 # §5.4·§7·§8 정정(Task 9)
```

---

### Task 1: 칸 둘과 «core 가 더한 줄» 술어

**Files:**
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts`(`salesOrderLines`)
- Create: `apps/core/drizzle/<timestamp>_add-extra-send-line-columns.sql` + `drizzle/meta/*`(생성), `apps/core/src/modules/sales-order/lines/core-added-line.ts`
- Test: `apps/core/src/modules/sales-order/lines/core-added-line.spec.ts`(유닛), `apps/core/src/modules/sales-order/lines/core-added-line.integration.spec.ts`(CHECK·SQL 술어)

**Interfaces:**
- Produces:
  ```ts
  // inventory.schema.ts — salesOrderLines
  /** 보낼 것 더하기(CS 허브 PR2c)로 core 가 더한 0원 줄의 사유. 일반·교환 줄은 null */
  extraSendReason: varchar('extra_send_reason', { length: 16 }).$type<ExtraSendReason>(),
  /** 재발송(missing·damaged)이면 다시 보낸 원래 줄. 그 밖은 null */
  resendOfLineId: uuid('resend_of_line_id').references((): AnyPgColumn => salesOrderLines.id),   // ON DELETE 기본(NO ACTION) — 주문 cascade 삭제가 같은 문장에서 둘 다 지운다
  // 테이블 옵션
  idxResendOf: index('idx_sales_order_lines_resend_of').on(t.resendOfLineId).where(sql`${t.resendOfLineId} IS NOT NULL`),
  extraSendCheck: check('ck_sales_order_lines_extra_send', sql`
    (${t.extraSendReason} IS NULL AND ${t.resendOfLineId} IS NULL)
    OR (${t.extraSendReason} IN ('missing', 'damaged') AND ${t.resendOfLineId} IS NOT NULL AND ${t.exchangeReturnLineId} IS NULL)
    OR (${t.extraSendReason} IN ('sample', 'service') AND ${t.resendOfLineId} IS NULL AND ${t.exchangeReturnLineId} IS NULL)`),

  // core-added-line.ts
  export const EXTRA_SEND_REASONS = ['missing', 'damaged', 'sample', 'service'] as const;
  export type ExtraSendReason = (typeof EXTRA_SEND_REASONS)[number];
  export const RESEND_REASONS: readonly ExtraSendReason[] = ['missing', 'damaged'];
  export interface CoreAddedLineMarks { exchangeReturnLineId: string | null; extraSendReason: string | null }
  /** 채널이 아닌 core 가 더한 줄 — 교환 대체 줄 또는 보낼 것 더하기 줄. 채널 품목 번호가 없고 채널 대조·발송 이벤트 줄에서 빠진다 */
  export function isCoreAddedLine(line: CoreAddedLineMarks): boolean
  /** 같은 판정을 SQL 로 — `line` 은 sales_order_lines 별칭(예: sql`exchange_line`) */
  export function coreAddedLineSql(line: SQL): SQL
  ```
  `isCoreAddedLine` 은 `isExchangeLine` 처럼 칸이 `undefined` 면(고르지 않고 읽은 행) `Error('sales order line was read without core-added marks')` 를 던진다. `ExtraSendReason` 타입은 스키마 파일이 `core-added-line.ts` 에서 type-only import 한다(순환이면 스키마 파일 안에 리터럴 합집합으로 두고 `core-added-line.ts` 가 거기서 가져온다 — 실행자 판단, 정본은 한 곳).

- [ ] **Step 1: 실패하는 스펙**
  - 유닛: `it('treats an exchange line as core-added')`, `it('treats an extra-send line as core-added')`, `it('treats a channel line as not core-added')`(둘 다 null), `it('throws when the marks were not selected')`(`{} as CoreAddedLineMarks`).
  - 통합(`describeIfDb`, 롤백형): 판매주문 하나에 줄 셋(일반·`sample`·`missing`+원래 줄) 을 넣고 `SELECT id FROM sales_order_lines l WHERE ${coreAddedLineSql(sql`l`)}` → 더한 둘. `it('rejects a resend without the original line')`(`missing` + `resend_of_line_id NULL` → CHECK 위반 `ck_sales_order_lines_extra_send`), `it('rejects a sample that points to an original line')`, `it('rejects an unknown reason')`.
- [ ] **Step 2:** 실행 → FAIL(모듈·칸 없음).
- [ ] **Step 3:** 스키마를 고치고 `npm run db:generate:core -- --name add-extra-send-line-columns`. 생성 SQL 을 읽어 ADD COLUMN 둘·FK·CHECK·부분 인덱스뿐인지 확인(다른 표 변경이 섞였으면 멈추고 보고). 스크래치 DB 에 migrate. `core-added-line.ts` 구현.
- [ ] **Step 4:** 두 스펙 PASS, `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 판매주문 줄에 보낼 것 더하기 사유·원래 줄 칸과 «core 가 더한 줄» 술어` (스키마+SQL+meta+술어 한 커밋).

---

### Task 2: 출고 쪽 판정을 «core 가 더한 줄»로 넓힌다

**Files:**
- Modify: `fulfillment/services/external-line-identity.ts`, `fulfillment/outbound-preparation/needs-info.ts`, `fulfillment/services/shipment-planning.service.ts`(원시 SQL 과 그 반환 타입), `fulfillment/services/dispatch-effects.ts`, `fulfillment/services/sellmate-handed-over-shipments.ts`
- Modify(픽스처): `fulfillment/services/__support__/sellmate-handed-over-fixtures.ts` — `markLineAsExtraSend(tx, salesOrderLineId, reason: 'sample')` 하나 더
- Test: `fulfillment/services/external-line-identity.spec.ts`(있으면 케이스 추가, 없으면 생성), dispatch-effects 통합 스펙(교환 줄 발송 케이스가 있는 파일 — `grep -rln "exchangeReturnLineId\|exchange" apps/core/src/modules/fulfillment/**/*dispatch*.integration.spec.ts` 로 찾는다), `sellmate-handed-over-shipments` 통합 스펙, `allocation-order.sql.integration.spec.ts`(두 정의 견줌 — 회귀)

**Interfaces:**
- Consumes: Task 1 `isCoreAddedLine`·`coreAddedLineSql`·`CoreAddedLineMarks`.
- Produces: `ExternalLineOrigin` 에 `extraSendReason: string | null` 추가(`CoreAddedLineMarks` 를 확장) — 타입이 두 호출자(needs-info·shipment-planning)에 그 칸을 고르게 강제한다. dispatch-effects 의 `ExchangeLineIdentity` → `CoreAddedLineIdentity`, 반환 칸 `exchangeLines` → `coreAddedLines`(이름만, 모양 그대로).

- [ ] **Step 1: 실패하는 스펙**
  - `it('trusts a core-added line without a channel item id')`: `isUntrustedExternalLine({ salesChannel: 'medusa', channelOrderItemId: null, channelProductId: 'p', exchangeReturnLineId: null, extraSendReason: 'sample' })` → false. 같은 것에 `extraSendReason: null` → true(지금 동작 유지).
  - dispatch 통합: `it('dispatches a core-added line without channel identity')` — 자사몰 주문의 판매 줄 하나를 `sample` 로(채널 품목 번호 null) 표시하고 그 줄만 담은 상자를 발송 → 던지지 않음, outbox `ShipmentShipped` payload `orders` 에 그 줄 없음, `SalesOrderShipmentDispatched` 한 행(그 주문). 기존 교환 케이스를 본으로 삼는다.
  - 셀메이트: `it('does not treat a core-added line of a handed-over order as Sellmate's')` — 넘긴 주문의 줄 하나를 `markLineAsExtraSend` → `loadSellmateLineIds` 에 없음, `sellmateLineSql` 술어로도 없음.
- [ ] **Step 2:** 실행 → FAIL.
- [ ] **Step 3:** 구현 — 각 자리의 «교환 줄» 비교를 술어로 바꾸고 주석의 «교환 줄»을 «core 가 더한 줄(교환·보낼 것 더하기)»로 고친다. `shipment-planning.service.ts` 원시 SQL 에 `sol.extra_send_reason AS "extraSendReason"`.
- [ ] **Step 4:** 바뀐 스펙 + `allocation-order.sql.integration.spec.ts` + 출고 준비(needs-info) 통합 스펙 → PASS. `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 출고 판정: 교환 줄 대신 «core 가 더한 줄»(보낼 것 더하기 포함)`.

---

### Task 3: 채널 변경 대조가 더한 줄을 채널 줄로 읽지 않는다

**Files:**
- Modify: `sales-order/channel-order-change/channel-order-change.types.ts`(유효 줄에 `extraSendReason`), `channel-order-change.reader.ts`(그 칸 선택), `channel-order-diff.ts`(`channelLinesOnly`·`removesAllLines` 가 `isCoreAddedLine`)
- Test: `channel-order-diff.spec.ts`(유닛 — 교환 줄 케이스 옆에)

**Interfaces:**
- Consumes: Task 1 술어.

- [ ] **Step 1: 실패하는 스펙**
  - `it('ignores a core-added line in the channel diff')`: 판매주문 줄 = 채널 줄 A(qty 2) + `sample` 줄(채널 품목 null, qty 1), 스냅샷 = A(qty 2) → `diffChannelSnapshot` 결과 `[]`(지금은 `unmatched_line`).
  - `it('removes all lines when only core-added lines remain')`: 같은 주문, 델타 = A 를 0 으로 `quantity_correction` → `removesAllLines` true.
- [ ] **Step 2:** FAIL. **Step 3:** 구현(스냅샷 쪽 걸러내기는 교환 줄의 채널 품목 번호 그대로 — 더한 줄은 번호가 없다). **Step 4:** 채널 변경 스펙 디렉터리 전부 PASS, `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 채널 변경 대조: 보낼 것 더하기 줄을 채널 줄로 읽지 않는다`.

---

### Task 4: K7 — 더한 줄만 고른 운영자 취소는 «돈 없는 취소»

**Files:**
- Modify: `sales-order/order-cancellation/order-cancellation.ts`, `order-cancellation.reader.ts`, `order-cancellation.types.ts`, `sales-order/services/sales-orders.service.ts`(`isExchangeLine` 주석 한 줄만)
- Test: `sales-order/order-cancellation/order-cancellation.money-free.integration.spec.ts`(새 파일, 기존 `order-cancellation` 통합 스펙의 조립·픽스처를 쓴다)

**Interfaces:**
- Consumes: Task 1 `coreAddedLineSql`.
- Produces:
  ```ts
  // order-cancellation.types.ts
  /** 돈 없는 취소(core 가 더한 0원 줄만) — 환불할 것이 없어 환불 기록을 만들지 않았다 */
  export const REFUND_NOT_REQUIRED = 'not_required';

  // OrderCancellationReader
  /** 주어진 줄 중 core 가 더한 줄(교환·보낼 것 더하기)의 id — 그 주문의 줄만 */
  coreAddedLineIds(salesOrderId: string, salesOrderLineIds: string[], tx: DbTx): Promise<Set<string>>
  ```
- 판정(`request` 맨 앞, 주문을 읽은 뒤): `moneyFree = 운영자 요청 && intent.lines 가 1개 이상 && 모든 줄 id 가 coreAddedLineIds 에 있음`. 순서: 주문 없음 404 → `moneyFree` 판정 → `moneyFree` 가 아니고 `seller_center` 면 지금 안내 → 키 필수 → `moneyFree` 면 `requestCoreSettled(intent, so, key, 'none')` → 아니면 지금 그대로.
- `requestCoreSettled` 에 마지막 인자 `money: 'core' | 'none'`(기존 호출은 `'core'`). `'none'` 이면: `settlesMoney` 판정을 건너뛰고, `alreadyRefundedAmount` 가 있으면 `BadRequestError('더한 줄의 취소엔 이미 돌려준 금액을 적지 않습니다')`, 재전송 판정·인쇄 gate·`salesOrders.cancel` 은 그대로 부르되 `walletRefund` 를 넘기지 않고 `effectFor`·`executeAfterCommit` 를 부르지 않는다. 결과 `{ kind: 'applied', scope: 'partial', refund: { refundStatus: REFUND_NOT_REQUIRED } }`.
- 채널 이름 리터럴을 쓰지 않는다(가드). 커널 문서 주석에 «돈 없는 취소» 한 문단.

- [ ] **Step 1: 실패하는 스펙** (운영자 사람·키는 기존 스펙과 같게; 더한 줄은 Task 1 칸으로 표시한 0원 줄 + FO 항목 — opener 를 직접 불러 만든다)
  - `it('cancels only core-added lines without money on a medusa order')`: 자사몰 주문, 더한 줄 전량 취소 → 결과 `refund.refundStatus === REFUND_NOT_REQUIRED`, 채널 취소 요청 행(`reason_code 'CHANNEL_CANCEL_REQUEST'`) 0, `cancellation_linked_wallet_refund` 링크 0, `sales_order_cancellation_lines` 에 그 줄, 그 줄의 FO 항목 `canceled_qty` = 수량, 판매주문 `status` 그대로. outbox 는 같은 조건의 수기(3pl) 부분 취소가 내는 이벤트 종류와 같은 집합(실행자가 3pl 쪽을 먼저 재고 그 값을 단언에 박는다).
  - `it('cancels only core-added lines without money on a manual order')`(3pl) → 환불 링크 0(지금은 `manual_pending`).
  - `it('cancels a core-added line of a marketplace order')`(naver) → 판매자센터 안내 대신 적용.
  - `it('keeps the channel path for a mix of bought and core-added lines')`(medusa, 산 줄 + 더한 줄) → 지금처럼 `BadRequestError`(채널 줄 번호 없음), 쓰기 0.
  - `it('takes core-added lines along in a full cancel')`(3pl, 발송 전 전체 취소) → 더한 줄의 FO 항목도 취소, 그 줄을 담은 상자 취소(또는 미뤄 둠 — 기존 전체 취소와 같은 결과).
  - `it('refuses an already refunded amount on a money-free cancel')`.
  - `it('replays a money-free cancel')`: 같은 키 두 번 → 둘째 `{ kind: 'replayed' }`, 취소 행 1.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** 새 스펙 + 커널 회귀(`sales-order/order-cancellation/*.integration.spec.ts`, `channel-cancel-request.integration.spec.ts`) + 가드(`npx jest apps/core/src/modules/sales-order --testPathPattern=guard`) → PASS, `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] K7: 더한 줄만 고른 운영자 취소는 돈 없는 취소(채널 요청·환불 기록 없음)`.

---

### Task 5: catalog — 품목 이름 읽기

**Files:**
- Create: `apps/core/src/modules/catalog/core/products/variant-display-name.reader.ts`
- Modify: catalog 의 그 리더를 provide·export 하는 모듈(`catalog.module.ts` 또는 products 하위 모듈 — `grep -rn "ProductMastersService" apps/core/src/modules/catalog/**/*.module.ts` 로 찾는다)
- Test: `variant-display-name.reader.integration.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface VariantDisplayName { variantId: string; name: string }
  @Injectable() export class VariantDisplayNameReader {
    /** 품목마다 판매주문 줄에 적을 이름 = 최신 버전 상품명 + (품목 이름이 있으면 ' ' + 품목 이름). 품목·버전이 지워졌거나 품목이 active 가 아니면 빠진다 */
    namesOf(variantIds: string[], tx?: AnyTx): Promise<Map<string, string>>
  }
  ```
  조인은 `buildChannelListingLookupQuery`(`catalog/core/channels/channel-listing-lookup.query.ts`)와 같은 축 — `productVariants`·`productMasterVariants`·`productMasterVersions`·`productMasters`, 버전 `status 'active'`·`deletedAt` null, 마스터 `deletedAt` null, 품목 `status 'active'`. 품목마다 `version desc, createdAt desc` 첫 행. 255자를 넘으면 자른다(`sales_order_lines.product_name` 길이).

- [ ] **Step 1: 실패하는 스펙** — `it('names a variant by its active product version')`(상품명 «앰플», 품목 이름 «50ml» → `앰플 50ml`), `it('uses the latest version name')`, `it('omits an inactive variant')`, `it('omits a deleted master')`. 픽스처는 catalog 통합 스펙의 기존 시드 도우미를 쓴다(`grep -rln "productMasterVersions" apps/core/src/modules/catalog/**/__support__`).
- [ ] **Step 2:** FAIL. **Step 3:** 구현·export. **Step 4:** PASS, `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] catalog: 판매주문 줄에 적을 품목 이름 리더`.

---

### Task 6: 판매주문 쪽 — 보낼 것 더하기 줄 생성기

**Files:**
- Create: `apps/core/src/modules/sales-order/extra-send/extra-send-line.creator.ts`
- Modify: `sales-order/sales-order.module.ts`(provide + exports, 주석 «주문 편집 관문(보낼 것 더하기)»)
- Test: `extra-send-line.creator.integration.spec.ts`

**Interfaces:**
- Consumes: Task 1 칸·`ExtraSendReason`; `LineCompositionManager.copyFrozen`·`freezeFromMatching`.
- Produces:
  ```ts
  export type ExtraSendLineSpec =
    | { kind: 'resend'; reason: 'missing' | 'damaged'; sourceLineId: string; quantity: number }
    | { kind: 'new'; reason: 'sample' | 'service'; variantId: string; productName: string; quantity: number; composition: readonly CompositionItem[] };
  @Injectable() export class ExtraSendLineCreator {
    /** 판매주문 행을 FOR UPDATE 로 잠그고 줄마다 0원 줄을 넣는다(채널 품목 번호 null). 구성은 resend 면 원래 줄에서 복사, new 면 상품매칭 구성으로 굳힌다. 넣은 줄 id 를 spec 순서대로 */
    create(tx: DbTx, salesOrderId: string, specs: readonly ExtraSendLineSpec[]): Promise<string[]>
  }
  ```
  resend 줄은 원래 줄의 `variantId`·`productName`·`fulfillmentKind`·`requiresShipping`·`channelProductId` 를 복사한다(교환 줄 생성 `customer-return.manager.ts` `createExchangeLines` 와 같은 칸). new 줄은 `fulfillmentKind 'physical'`, `requiresShipping true`, `channelProductId null`. 둘 다 `unitPrice 0`·`totalPrice 0`·`channelOrderItemId null`. 판정(그 주문의 줄인지 등)은 관문 미리보기 몫이고 생성기는 결함이면 `Error` 를 던진다(원래 줄이 다른 주문 → `Error`).

- [ ] **Step 1: 실패하는 스펙** — `it('creates a resend line with the frozen composition of the original')`(행 칸: `extra_send_reason 'missing'`, `resend_of_line_id`, `unit_price 0`, 구성 행이 원래 줄과 같음), `it('creates a sample line frozen from the given composition')`(`composition_source 'matching'`), `it('locks the sales order')`(두 번째 연결에서 `SELECT … FOR UPDATE NOWAIT` 가 실패 — 어렵다면 생략하고 Step 3 에서 코드 리뷰로 확인), `it('throws when the original line belongs to another order')`.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** PASS + `order-cancellation.guard.spec.ts`(판매주문 코드가 출고 표를 안 씀) PASS, `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 판매주문: 보낼 것 더하기 0원 줄 생성기`.

---

### Task 7: 편집 «보낼 것 더하기»

**Files:**
- Create: `apps/core/src/modules/order-edit/handlers/send-extra.handler.ts`
- Modify: `order-edit.types.ts`, `dto/order-edit.dto.ts`, `order-edit-target.reader.ts`, `order-edit.module.ts`(처리기 등록, `ExchangeShipmentModule`·catalog 리더 모듈·`ProductSkuMappingService` 를 export 하는 상품매칭 모듈 import — 순환이면 멈추고 보고), `sales-order/amendments/operator-edit-delta.ts`
- Test: `handlers/send-extra.handler.integration.spec.ts`, `order-edit.dto.spec.ts`

**Interfaces:**
- Consumes: Task 1 `EXTRA_SEND_REASONS`·`RESEND_REASONS`·`isCoreAddedLine`; Task 5 `VariantDisplayNameReader.namesOf`; Task 6 `ExtraSendLineCreator.create`; `ExchangeShipmentOpener.open`; `ProductSkuMappingService.getByVariant` + `resolveLineComposition`; `selectFrozenCompositions`; `selectEntrancePassword`; PR2b 처리기 모양(`TransactionOrderEditHandler`).
- Produces:
  ```ts
  // order-edit.types.ts — OrderEditInput 에 추가
  export type SendExtraLineInput = { resendOfLineId: string; quantity: number } | { variantId: string; quantity: number };
  | { kind: 'send_extra'; reason: ExtraSendReason; lines: SendExtraLineInput[] }

  // operator-edit-delta.ts — OperatorEditDelta 에 추가
  | {
      type: 'extra_send';
      reason: ExtraSendReason;
      lines: { salesOrderLineId: string; resendOfLineId: string | null; variantId: string; quantity: number }[];
      fulfillmentOrderId: string;
      shipmentId: string;
    }

  // OrderEditTargetReader
  /** 이 주문 줄이 담긴, 취소되지 않은 가장 최근 상자(created_at desc, id desc)의 받는 분 — 없으면 null */
  latestRecipientOfOrder(tx: DbTx, salesOrderId: string): Promise<{ shipmentId: string; recipientSnapshot: unknown; entrancePassword: string | null } | null>
  /** 그 주문의 FO(0..1) — 없으면 null */
  fulfillmentOrderOf(tx: DbTx, salesOrderId: string): Promise<{ id: string; warehouseId: string | null } | null>
  /** 그 주문의 줄 — 재발송 판정용 */
  orderLinesForResend(tx: DbTx, salesOrderId: string, lineIds: string[]): Promise<{ id: string; variantId: string; productName: string; quantity: number; exchangeReturnLineId: string | null; extraSendReason: string | null }[]>
  /** SKU 중 직배(stock_type 'drop_shipped')인 것 */
  dropShippedSkuIds(tx: DbTx, skuIds: string[]): Promise<Set<string>>

  class SendExtraEditHandler implements TransactionOrderEditHandler<'send_extra', SendExtraPlan>   // permission 'order.claim.write'
  ```
- **미리보기**(거절 순서, 거절은 전부 `ORDER_EDIT_BLOCKED` 이고 2 만 `ORDER_EDIT_TARGET_NOT_IN_ORDER`):
  1. 모양 — 재발송 사유인데 `resendOfLineId` 가 없는 줄: `누락·파손 재발송은 이 주문의 상품 줄을 골라 다시 보냅니다`; 샘플·서비스인데 `variantId` 가 없는 줄: `샘플·서비스는 보낼 상품을 검색해 고릅니다`; 같은 `resendOfLineId`·`variantId` 둘: `같은 상품을 두 번 골랐습니다`
  2. 원래 줄이 이 주문의 줄이 아님 → `이 주문의 상품 줄이 아닙니다`
  3. 원래 줄이 더한 줄(`isCoreAddedLine`) → `더한 줄은 다시 보낼 수 없습니다 — 처음 산 줄을 고르세요`
  4. 재발송 수량 > 원래 줄 수량 → `주문 수량({n}개)보다 많이 다시 보낼 수 없습니다`
  5. 원래 줄에 굳은 구성이 없음(`selectFrozenCompositions` 비어 있음) → `구성이 정해지지 않은 상품(인쇄·디지털 등)은 다시 보낼 수 없습니다`; 샘플·서비스 품목 이름이 없음(`namesOf` 에 없음) → `판매 중인 상품을 찾을 수 없습니다`; 상품매칭 판정이 `follow` 가 아님 → `상품매칭이 없는 상품은 보낼 수 없습니다`(`resolveLineComposition` 에 줄 모양 `{ id: variantId, fulfillmentKind: 'physical', requiresShipping: true, compositionSource: null, almondDesignId: null, printFileId: null }`)
  6. FO 없음 → `출고주문이 아직 없는 주문엔 보낼 것을 더할 수 없습니다 — 출고주문이 생긴 뒤 다시 하세요`; FO 창고 없음 → `창고에서 내보내는 주문이 아니라 보낼 것을 더할 수 없습니다`
  7. 구성 SKU 중 직배 → `입점사 직배 상품은 아직 더해 보낼 수 없습니다`
  - 효과(이 순서): 줄마다 `{productName} {quantity}개를 0원으로 더 보냅니다({사유 라벨})` (gain) — 라벨 `missing 누락 재발송`·`damaged 파손 재발송`·`sample 샘플`·`service 서비스`; 그 뒤 `새 상자를 엽니다 — 받는 분은 이 주문의 가장 최근 상자 주소입니다` 또는(최근 상자 없음) `새 상자를 엽니다 — 받는 분은 주문서 주소입니다` (neutral).
  - 지문 `{ foId, lines: 해석한 줄(원래 줄 id 또는 품목 id, 수량, 구성 정렬), recipient: { shipmentId, recipientSnapshot, entrancePassword } | null }` — 토큰은 sha256 이라 주소가 새지 않는다. 계획 = 해석한 줄(`ExtraSendLineSpec` + `variantId`) + 받는 분 + `foId`.
- **적용**: `creator.create(tx, salesOrderId, specs)` → `opener.open(tx, { salesOrderId, lines: 줄마다 { salesOrderLineId, variantId, quantity, composition }, recipientSnapshot, entrancePassword })` → 델타 `extra_send` 한 개, 효과 = 미리보기 효과, 링크 `[{ targetType: 'shipment', targetId: shipmentId, relationName: 'applied_by' }]`, `relatedOrders []`, `amendmentId null`.
- DTO: `SendExtraLineDto { @IsOptional @IsUUID resendOfLineId; @IsOptional @IsUUID variantId; @IsInt @Min(1) @Max(999) quantity }`, `SendExtraEditDto { kind: 'send_extra'; @IsIn(EXTRA_SEND_REASONS) reason; @IsArray @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => SendExtraLineDto) lines }`, 판별자·`oneOf` 목록에 더한다. 줄마다 `resendOfLineId`·`variantId` 중 정확히 하나 — DTO 에서 거른다(같은 모양 검사 데코레이터가 이미 있으면 그것, 없으면 미리보기 1번이 지킨다).

- [ ] **Step 1: 실패하는 스펙** — 주문은 PR2a·2b 스펙과 같은 도우미로(FO·작성 중/발송된 상자), 관문은 `wireOrderEdit(savepointDbService(tx), [handler], checkpoints)`. 사람: `order.order.edit`·`order.claim.write`.
  - `it('resends a missing line in a new draft box')`: 발송된 상자가 있는 주문, 원래 줄 1개 `missing` → 적용 → 새 판매 줄(0원, `resend_of_line_id`), FO 항목 하나(그 줄), 새 작성 중 상자, 기록 1행(`deltas[0].type 'extra_send'`), 응답 효과 첫 줄 `{상품명} 1개를 0원으로 더 보냅니다(누락 재발송)`.
  - `it('sends a sample of a product not in the order')`: catalog 에 품목 하나·상품매칭 하나를 시드 → `sample` → 줄 `product_name` 이 리더의 이름, 구성 `matching`.
  - `it('uses the latest box address')`: 최근 상자의 받는 분만 바꿔 둠(주문서 주소 그대로) → 새 상자 `recipient_snapshot` = 그 상자 값, 효과에 «가장 최근 상자 주소».
  - `it('falls back to the order address without a box')`: FO 는 있고 상자가 모두 취소된 주문 → 주문서 주소, 효과 «주문서 주소».
  - `it('refuses an order without a fulfillment order')`, `it('refuses a drop-shipped SKU')`, `it('refuses resending more than ordered')`, `it('refuses resending a core-added line')`, `it('refuses a line of another order')`, `it('refuses a sample without a product match')` — 각각 위 문구, 쓰기 0.
  - `it('needs claim write permission')`: `order.claim.write` 없는 사람 → 미리보기 `ORDER_EDIT_NOT_PERMITTED`.
  - `it('replays the same idempotency key')`: 같은 키 두 번 → 같은 `amendmentId`, 새 판매 줄 1.
  - `order-edit.dto.spec.ts`: `it('accepts a resend')`, `it('rejects an unknown extra send reason')`, `it('rejects a zero quantity extra line')`.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** 처리기·DTO 스펙 + order-edit 스펙 전부 PASS, `npx jest scripts/security libs/authorization --maxWorkers=2` PASS, `npm run type-check` → 0, `npx eslint 'apps/core/src/modules/order-edit/**/*.ts'` → 0.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 보낼 것 더하기(누락·파손 재발송·샘플·서비스)`.

---

### Task 8: 취소 편집의 «더한 줄» 갈래

**Files:**
- Modify: `order-edit/handlers/cancel.handler.ts`, `handlers/cancel-effects.ts`, `order-edit-target.reader.ts`
- Test: `handlers/cancel.handler.integration.spec.ts`, `handlers/cancel-effects.spec.ts`

**Interfaces:**
- Consumes: Task 4 `REFUND_NOT_REQUIRED`·커널의 돈 없는 판정(같은 조건을 관문이 미리 본다); Task 1 `isCoreAddedLine`.
- Produces:
  ```ts
  // cancel-effects.ts
  CancelPreviewFacts.route: 'command' | 'core' | 'free'
  // OrderEditTargetReader
  coreAddedLineIds(tx: DbTx, salesOrderId: string, lineIds: string[]): Promise<Set<string>>
  ```
- 처리기의 경로 판정 `routeOf` → `lines` 가 1개 이상이고 모두 더한 줄이면 `'free'`, 아니면 지금 그대로(`cancellationCapabilityOf`). `'free'` 는:
  - 미리보기: `seller_center` 거절·«채널 줄 번호 없음» 거절(PR2b 7번)을 건너뛴다. `alreadyRefundedAmount` 가 있으면 `ORDER_EDIT_BLOCKED` `더한 줄의 취소엔 이미 돌려준 금액을 적지 않습니다`. `permissions` 는 `core` 와 같다(작업 중 상자면 reopen).
  - `kernelDone`·`settle` 은 `core` 갈래(취소 행을 키로 찾는다, 관문 행 `cancel_line`) 그대로.
- 섞인 고르기(더한 줄 + 산 줄)이고 경로가 `command`·`seller_center` → `ORDER_EDIT_BLOCKED` `보낼 것 더하기로 더한 줄은 따로 취소하세요`(seller_center 판정보다 먼저).
- 효과: `route 'free'` → 4·5 번 대신 `더한 줄이라 돌려줄 돈이 없습니다` (neutral). 나머지 항목·순서는 그대로.

- [ ] **Step 1: 실패하는 스펙**
  - 효과 유닛: `it('says there is no money for core-added lines')` → 그 문자열·tone, 환불 문구 없음.
  - 처리기: `it('cancels a core-added line of a medusa order without money')`: Task 7 처리기로(또는 Task 6 생성기 + opener 로) 더한 줄을 만든 자사몰 주문 → 미리보기 효과에 `더한 줄이라 돌려줄 돈이 없습니다` → 적용 응답 `status 'applied'`, 관문 행 1(`cancel_line`), 채널 요청 행 0, 환불 링크 0.
  - `it('cancels a core-added line of a marketplace order')`(naver) → 판매자센터 거절 없이 적용.
  - `it('refuses a mix of bought and core-added lines on a medusa order')` → 위 문구.
  - `it('finishes the record when the money-free kernel already ran')`: PR2b «kernel already ran (manual partial)» 와 같은 모양.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** 취소 처리기·효과 스펙 + order-edit 스펙 전부 PASS, `npm run type-check` → 0.
- [ ] **Step 5:** 커밋 `[core] 주문 편집: 더한 줄만 고른 취소는 돈 없는 취소`.

---

### Task 9: 마무리 — 설계 정정 · 게이트 · 부팅 · PR 본문

- [ ] **Step 1: 설계 정정** (`docs/superpowers/specs/2026-12-01-cs-hub-order-edit-design.md`):
  - §5.4 «보낼 것 더하기»: 재발송은 이 주문의 줄을 골라 그 구성을 복사하고, 샘플·서비스는 검색으로 고른 품목(이름은 catalog, 구성은 그 순간의 상품매칭)(사용자 2026-12-03). 더한 줄은 주문을 따른다 — 전체 취소면 함께 취소되고, 더한 줄만 고른 운영자 취소는 채널과 상관없이 돈 없는 취소(사용자 2026-12-03). FO 없는 주문·직배 SKU 는 거절.
  - §7 «0원 교환 줄을 교환으로 읽는 곳»: 확인 결과 없음(교환은 언제나 `exchange_return_line_id`), 교환과 같게 다뤄지는 곳(재고 수요·반품 가능 소포)을 한 줄.
  - §8 끝에 결정 두 줄(위 두 사용자 결정).
- [ ] **Step 2:** 이 PR 의 통합 스펙 전부: `DATABASE_URL=$SCRATCH npx jest --runInBand --testPathPattern='apps/core/src/modules/(order-edit|sales-order/(lines|extra-send|order-cancellation|channel-order-change)|catalog/core/products)'` → PASS. 출고 회귀(Task 2 Step 4 목록) → PASS.
- [ ] **Step 3:** 게이트 — E2E 스택이 내려가 있을 때만: `npm run type-check` → 0, `npx jest --maxWorkers=2` → 실패 0(ICU 근태 스펙 등은 develop 기준선과 비교). 스택이 떠 있으면 건너뛰고 PR 본문에 적는다.
- [ ] **Step 4:** 부팅 확인(같은 조건) — 워크트리에서 메인의 `apps/core/.env` 로 core 를 띄워 «Nest application successfully started», DI 오류 없음(새 주입: `ExtraSendLineCreator`·`VariantDisplayNameReader`·`ExchangeShipmentOpener`), `Mapped {/order-edits/preview, POST}`·`Mapped {/order-edits, POST}`. PR1·2a·2b 의 미실행 부팅 확인도 이것으로 갈음한다.
- [ ] **Step 5:** PR 본문(`mattpocock-skills:pr` 스킬): 배포 = core 한 번, **마이그 있음 — `migrate → deploy`**(테넌트 core DB 마다, `deploy:preflight` 가 expand 로 읽는지 확인), 배포 전 테넌트마다 `SELECT count(*) FROM sales_order_lines`(CHECK·인덱스가 표를 훑는다). 화면 없음(휴면). 동작 변경: 운영자가 더한 줄만 고른 취소(K7)는 돈 없는 취소 — 지금 호출자(고객 문·관문)는 그 줄을 고를 일이 없어 실질 변화 없음. 알려진 한계: 재고 보충 수요가 더한 줄을 원래 주문일 수요로 센다 · 마이페이지 반품 가능 소포가 더한 줄 몫을 센다 · 더한 줄은 직배 SKU 를 못 받는다 · 섞인 고르기(산 줄 + 더한 줄)는 자사몰·마켓에서 따로 취소해야 한다 · 원래 줄이 인쇄·디지털이면 재발송 불가 · CS팀 공지(설계 §5.4) 배포 전 사람 일 · PR6 전 DB 풀 고갈(lock_timeout 없음) 그대로.
- [ ] **Step 6:** 커밋 `[docs] CS 허브 설계: 보낼 것 더하기의 상품 고르기와 더한 줄의 취소`.
