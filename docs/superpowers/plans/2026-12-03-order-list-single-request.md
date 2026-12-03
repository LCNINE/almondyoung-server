# 주문 목록 한 번에 받기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 주문내역·묶음정리 화면이 한 페이지를 Core 요청 1번, user-service 요청 1번으로 그린다.

**Architecture:** core `GET /sales-orders` 에 `include=detail,work` 를 더해 상세 전용 값 세 가지와 상자 정보를 목록과 같은 트랜잭션에서 싣는다. user-service 에 `GET /admin/users/batch?ids=` 를 더한다. admin-web `use-order-rows.ts` 는 주문마다 보내던 상세·회원 요청을 없애고, 받은 상자 정보를 work-view 캐시에 미리 넣는다.

**Tech Stack:** NestJS + Drizzle(postgres.js), Jest, Next.js admin-web + TanStack Query.

**Spec:** `docs/superpowers/specs/2026-12-03-order-list-single-request-design.md`

## Global Constraints

- `include` 가 없으면 `GET /sales-orders` 응답은 지금과 같다.
- `include` 의 모르는 값은 무시한다(400 아님).
- `include` 에 `work` 가 있고 `limit > 100` 이면 400(`BadRequestError`).
- user-service batch 상한 100명, 넘으면 400. 권한 `customer.profile.read`.
- 층 규칙: Controller → Service → Reader. 컨트롤러에 try/catch 없음. 서비스는 흐름만.
- 트랜잭션은 `dbService.run(fn, tx)` 하나로 전파한다. 로컬 `inTx` 금지.
- core 는 직접 발행하지 않는다(이번 작업은 읽기뿐).
- 주석에 이슈 번호 금지. 설명 주석 금지(번역·로직 흐름 한 줄만). 특수 인용부호(«» 「」 『』) 금지.
- 커밋에 Claude 공동저자 줄 금지.
- jest 는 `--maxWorkers=2`, 바뀐 파일 스펙만. 통합 스펙은 `describeIfDb` 가드.
- 배포 순서: Core·user-service 먼저, AdminWeb 다음. 마이그 없음.

## Review Focus

1. 한 페이지에 환불 링크가 여러 개인 주문과 없는 주문이 섞인 경우: 없는 주문은 `refundLinks: []`, 화면 환불 상태는 지금과 같다. → Task 1 스펙.
2. 취소 요청 행이 한 주문에 여러 개: 최신 1건(`createdAt desc, id desc`)만 실린다. 단건 `latestFor` 와 같은 순서. → Task 1 스펙.
3. 빈 페이지(`orders.length === 0`)에 `include=detail,work`: 응답에 `works: []`, 쿼리를 더 돌리지 않는다. → Task 2 스펙.
4. user-service batch 에 같은 id 중복·없는 id·빈 문자열: 중복은 한 번, 없는 id 는 빠짐, 빈 `ids` 는 400. → Task 3 스펙.
5. 목록이 다시 읽혀 페이지가 바뀌는 동안 work-view 캐시 키가 이전 ids 를 가리키는 경우: 새 페이지 ids 로만 미리 넣고, 화면은 그 키로 `ready` 가 된다. → Task 4 스펙.

---

### Task 1: core 여러 건 Reader (취소 요청 · 현장 취소 대기 · 환불 링크)

**Files:**
- Create: `apps/core/src/modules/sales-order/services/sales-order-detail-extras.reader.ts`
- Modify: `apps/core/src/modules/sales-order/services/sales-orders.service.ts` (`getOne` 715-762, `loadWarehouseCancelPending` 764-789 삭제)
- Test: `apps/core/src/modules/sales-order/services/sales-order-detail-extras.integration.spec.ts`

**Interfaces:**
- Produces (상태 없는 클래스, 생성자 인자 없음. `getOne` 이 `new` 로 쓴다 — 서비스 생성자에 인자를 더하면 위치 인자로 만드는 스펙들이 깨진다):
  - `cancelRequests(orderIds: string[], db: DbTx | WmsDb): Promise<Map<string, AmendmentRow>>` — 주문 id → 최신 채널 취소 요청 행. 조건은 `ChannelCancelRequestReader.latestFor` 와 같다(`reasonCode = CHANNEL_CANCEL_REQUEST_REASON`, 정렬 `createdAt desc, id desc`). `DISTINCT ON (sales_order_id)` 또는 정렬 후 첫 행.
  - `warehouseCancelPending(orderIds: string[], db): Promise<Map<string, number>>` — 판매 줄 id → 수량. 지금 `loadWarehouseCancelPending` 의 `eq(salesOrderId, id)` 를 `inArray` 로.
  - `refundLinks(orderIds: string[], db): Promise<Map<string, RefundLinkView[]>>` — `source_type = 'sales_order' AND source_id IN (...) AND relation_name = 'cancellation_linked_wallet_refund'`.
  - `type RefundLinkView = { id: string; relationName: string; metadata: Record<string, unknown>; occurredAt: Date; createdAt: Date }`
  - 빈 `orderIds` 면 쿼리 없이 빈 Map.

- [ ] **Step 1: 통합 스펙 작성** (`describeIfDb`, `inRollbackTx`·`makeDb` 는 `../../fulfillment/services/__support__`, 행 삽입은 `sales-orders.list.integration.spec.ts` 의 방식)
  - `cancelRequests`: 주문 A 에 취소 요청 2건(나중 것이 최신), 주문 B 0건 → `get(A).id` 가 나중 것, `has(B)` false. 결과가 `new ChannelCancelRequestReader().latestFor(A, tx)` 와 같은 id.
  - `refundLinks`: A 에 환불 링크 2건 + 다른 relation 링크 1건, B 0건 → `get(A)` 길이 2, `get(B) ?? []` 길이 0.
  - `warehouseCancelPending`: 두 주문 모두 대기 상자 없으면 빈 Map.
  - 빈 배열 입력 → 세 메서드 모두 빈 Map.
- [ ] **Step 2: 실패 확인** — `npx jest apps/core/src/modules/sales-order/services/sales-order-detail-extras --maxWorkers=2` 가 모듈 없음으로 실패(로컬 DB 가 없으면 skip 이므로 `dotenv -e apps/core/.env --` 를 앞에 붙여 실행).
- [ ] **Step 3: Reader 구현**
- [ ] **Step 4: `getOne` 이 Reader 를 쓰게 바꿈** — `cancelRequests([id], db).get(id)`, `warehouseCancelPending([id], db)` (지금처럼 `foRow?.hasCancelWaitingBox` 일 때만). `businessTimeline` 은 그대로. 옛 `loadWarehouseCancelPending` 삭제.
- [ ] **Step 5: 통과 확인** — 같은 명령 PASS, `sales-orders.cancellation-reads.integration.spec.ts` 도 PASS.
- [ ] **Step 6: 커밋** `[core] 주문 상세 전용 값 세 가지를 여러 건으로 읽는 Reader 를 둔다`

### Task 2: core 목록 `include=detail,work`

**Files:**
- Create: `apps/core/src/modules/sales-order/services/sales-order-list-view.service.ts`
- Create: `apps/core/src/modules/sales-order/services/sales-order-list-view.service.spec.ts`
- Modify: `apps/core/src/modules/sales-order/dto/sales-order-filter.dto.ts` (`include?: string`)
- Modify: `apps/core/src/modules/sales-order/controllers/sales-orders.controller.ts:330-356` (`list` 가 새 서비스 호출, `@PiiResponse` 경로 확인)
- Modify: `apps/core/src/modules/sales-order/sales-order.module.ts` (provider 등록)

**Interfaces:**
- Consumes: Task 1 Reader. `SalesOrdersService.list(params, tx)`. `OrderWorkViewReader.forOrders(ids, tx): Promise<OrderWorkViewOrderDto[]>`.
- Produces: `SalesOrderListViewService.list(params: SalesOrderFilterDto): Promise<ListPage>`
  - `include` 파싱: 쉼표로 나눠 trim, `detail`·`work` 만 인정.
  - `work` 이고 `(params.limit ?? 20) > 100` → `BadRequestError`.
  - `dbService.run(trx => …)` 안에서 `SalesOrdersService.list(params, trx)` → 페이지가 비면 `works: []` 만 붙여 반환(work 요청 시) → `detail` 이면 각 `data[]` 에 `cancelRequest: toCancelRequestView(row) ?? null`, `refundLinks`, `lines[].warehouseCancelPendingQty` → `work` 면 최상위 `works`.
  - `include` 없으면 `SalesOrdersService.list` 결과 그대로.

- [ ] **Step 1: 유닛 스펙** (Reader·`SalesOrdersService`·`OrderWorkViewReader` 를 jest 목으로)
  - `include` 없음 → `list` 결과와 `toEqual`, Reader·work 호출 0회.
  - `include: 'detail,work,foo'` → 각 항목에 `cancelRequest`, `refundLinks`, `lines[0].warehouseCancelPendingQty` 가 있고 최상위 `works` 가 `forOrders` 반환값.
  - 환불 링크 없는 주문 → `refundLinks: []`, 취소 요청 없는 주문 → `cancelRequest: null`.
  - `include: 'work', limit: 101` → `BadRequestError`.
  - 빈 페이지 + `include: 'detail,work'` → `works: []`, Reader·`forOrders` 호출 0회.
- [ ] **Step 2: 실패 확인** — `npx jest apps/core/src/modules/sales-order/services/sales-order-list-view --maxWorkers=2` FAIL.
- [ ] **Step 3: 서비스·DTO·컨트롤러·모듈 구현.** DTO `include` 는 `@IsOptional() @IsString()`. 컨트롤러 `list` 는 `return this.listView.list(query)`.
- [ ] **Step 4: 개인정보 확인** — `cancelRequest`(`toCancelRequestView` 반환 모양)와 환불 링크 `metadata` 에 자유 입력(사유·메모)이 있으면 `data[].cancelRequest.<필드>`·`data[].refundLinks[].metadata.<필드>` 를 `'text'` 로 목록 `@PiiResponse` 에 더한다. 단건 상세 선언에 없으면 더하지 않는다(상세와 같은 기준). 결과를 커밋 메시지 본문에 한 줄 적는다.
- [ ] **Step 5: 통과 확인** — 위 스펙 PASS + `npx jest libs/authorization --maxWorkers=2`(라우트 분류·PII 가드) PASS + `npx tsc --noEmit -p apps/core/tsconfig.app.json` 에러 0.
- [ ] **Step 6: 커밋** `[core] 주문 목록이 include 로 상세 전용 값과 상자 정보를 함께 준다`

### Task 3: user-service 회원 여러 명 조회

**Files:**
- Create: `apps/user-service/src/api/admin/users/users-batch.reader.ts`
- Create: `apps/user-service/src/api/admin/users/dto/users-batch-query.dto.ts`
- Create: `apps/user-service/src/api/admin/users/users-batch.reader.spec.ts` (또는 기존 통합 스펙 방식이면 `users-batch.integration.spec.ts`, `describeIfDb`)
- Modify: `apps/user-service/src/api/admin/users/users.controller.ts` (`:userId` 라우트보다 위)
- Modify: `apps/user-service/src/api/admin/users/users.service.ts` (위임 한 줄)
- Modify: `apps/user-service/src/api/admin/users/users.module.ts`
- Modify: `scripts/security/pii-routes.ts` (`'user-service GET /admin/users/batch'`)

**Interfaces:**
- Produces: `GET /admin/users/batch?ids=a,b,c` → `{ users: Array<{ id: string; username: string | null; loginId: string | null; email: string | null; phoneNumber: string | null }> }`
  - DTO: `ids` 쉼표 목록 → `@Transform` 으로 배열, `@ArrayMinSize(1) @ArrayMaxSize(100) @IsUUID('all', { each: true })`. 중복 제거는 Reader.
  - Reader: `users` left join `profiles`, `inArray(users.id, ids)`. 테넌트 범위는 단건 `getUserById` 와 같은 클라이언트(`getClient()`)를 쓴다.
  - 데코레이터: `@PiiResponse({ fields: { 'users[].username': 'name', 'users[].email': 'email', 'users[].phoneNumber': 'phone' }, subjects: [{ path: 'users[].id', type: 'user' }] })`, `@RequirePermission('customer.profile.read')`, `@Get('batch')`.

- [ ] **Step 1: 스펙** — 두 회원 + 없는 id + 중복 id → 길이 2, 각 값이 단건 `getUserById` 의 `username`·`loginId`·`email`·`profile.phoneNumber` 와 같다. DTO 검증: 101개 → 에러, 빈 `ids` → 에러.
- [ ] **Step 2: 실패 확인** — `npm run test:user-service -- users-batch --maxWorkers=2` FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 위 PASS + `npx jest scripts/security libs/authorization --maxWorkers=2` PASS(`pii-routes.spec.ts`, `route-classification.spec.ts`) + user-service type-check 에러 0.
- [ ] **Step 5: 커밋** `[user-service] 관리자 회원 여러 명을 한 번에 조회한다`

### Task 4: admin-web 목록 한 번으로 그리기

**Files:**
- Modify: `apps/admin-web/src/lib/types/dto/orders.ts` (`SalesOrdersQuery.include?: string`, 목록 항목에 `cancelRequest?`·`refundLinks?`·줄 `warehouseCancelPendingQty?`, 응답 `works?: OrderWork[]`)
- Modify: `apps/admin-web/src/lib/api/domains/customer/index.ts` (`getCustomersByIds(ids: string[]): Promise<CustomerBasic[]>`, 100개씩 나눠 부름)
- Modify: `apps/admin-web/src/features/order/history/hooks/use-order-rows.ts`
- Modify: `apps/admin-web/src/lib/services/orders/order-work-view.ts` (캐시 키 함수 `workViewKey(ids: string[])` 를 내보내 두 곳이 같은 키를 쓴다)
- Test: `apps/admin-web/src/features/order/history/hooks/use-order-rows.render.spec.tsx` (새 파일, `@jest-environment jsdom`)

**Interfaces:**
- Consumes: Task 2 응답 모양, Task 3 응답 모양.
- Produces: `useSalesOrderRows` 의 반환 모양은 그대로(`data.items`, `pageCount`, `listSettled`, `listFailed`, `isInitialLoading`, `refetchList`). 화면 두 곳은 손대지 않는다.

변경 요점(`use-order-rows.ts`):
- 목록 갈래(`orderIds` 없음): `getSalesOrders({ ...listParams, include: 'detail,work' })`. 응답 `works` 를 `queryClient.setQueryData(workViewKey(ids), works)` 로 넣는다. ids 는 응답 `data` 의 id 순서(두 화면이 `useOrderWorkView` 에 넘기는 `[...new Set(rows.map(r => r.orderId))]` 와 같은 순서).
- 상세 쿼리(2번) 삭제. `detail` 자리에 목록 항목을 쓴다. 환불은 `refundOfTimeline(item.refundLinks ?? [])`.
- 3초 재조회: 목록 쿼리의 `refetchInterval` 로 옮기고 `awaitsSettlementResult(listQuery.state.data?.data ?? [], Date.now())`.
- `memoLoaded`: 목록 데이터가 현재 값이면 true(`!listQuery.isPlaceholderData`).
- `orderIds` 갈래(나누기 창)는 지금대로 상세를 주문마다 부른다(스펙 결정).
- 회원: `getCustomersByIds(userIds)` 1번.

- [ ] **Step 1: 렌더 스펙** (`orders.salesOrders`·`customerApi` 를 jest 목, 실제 `QueryClient`)
  - 목록 응답만으로 행이 만들어지고 `getSalesOrder` 호출 0회.
  - 목록 요청 파라미터에 `include: 'detail,work'`.
  - 응답 `works` 가 `workViewKey(ids)` 캐시에 들어간다(`queryClient.getQueryData`).
  - 페이지(offset)가 바뀌면 새 ids 키에 새 `works` 가 들어간다.
  - 정산 대기 `cancelRequest` 가 있으면 3초 뒤 목록을 다시 부른다(fake timers).
  - 회원 조회가 1번, 인자는 고유 customerId 들.
  - 환불 링크가 있는 주문의 `refundStatus` 가 `refundOfTimeline` 결과와 같다.
- [ ] **Step 2: 실패 확인** — `npm run test:admin-web -- --maxWorkers=2 apps/admin-web/src/features/order/history/hooks` FAIL.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 위 PASS + `apps/admin-web/src/features/order/consolidation` 스펙 PASS + `npm run test:admin-web -- --maxWorkers=2 pii-screens` PASS(화면 게이트가 표시를 바꾸라고 하면 그대로 고친다) + `npx tsc --noEmit -p apps/admin-web/tsconfig.json` 에러 0.
- [ ] **Step 5: 커밋** `[admin-web] 주문내역·묶음정리가 목록 한 번과 회원 조회 한 번으로 그린다`

### Task 5: 마무리

- [ ] **Step 1:** 계획·스펙 문서 커밋 `[docs] 주문 목록 한 번에 받기 설계와 계획`
- [ ] **Step 2:** 바뀐 파일 lint(`npx eslint <files>`)·prettier 확인.
- [ ] **Step 3:** Codex 서브에이전트 전체 리뷰(브랜치 diff 대비 develop). 지적을 반영하면 해당 Task 이름으로 추가 커밋.
- [ ] **Step 4:** push·PR·머지·배포는 사용자 지시를 받은 뒤.
