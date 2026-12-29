# 반품 입고처리(관리자 웹·물류앱) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 관리자 웹 반품·교환 관리에서 반품을 바로 입고처리하고, 물류앱 메뉴 4번 반품을 단순한 새 화면으로 연다.

**Architecture:** 도착(`POST /admin/customer-returns/:id/arrivals`)과 검수(`POST …/:id/inspection`)는 그대로 쓴다. core 에는 목록 조건과 받을 수 있는 창고 조회만 더한다. 물류앱은 기존 수량 세기(`domains/customer-returns/tally.ts`)를 쓰고, 옛 작업 화면 안에 있던 보내기 로직을 훅으로 꺼내 새 화면과 함께 쓴다.

**Tech Stack:** NestJS + Drizzle(core), Next.js + React Query(admin-web), Tauri + React + TanStack Router(warehouse-app).

**Spec:** 승인된 시안 `.superpowers/mockup/*.dc.html` (git 에 없는 작업용 사본) + 이 문서의 "화면이 하는 일".

## Global Constraints

- DB 스키마 변경 없음. 마이그레이션 없음. 도착·검수의 서버 규칙은 최종 검토에서 두 가지를 바꿨다 — 화면이 알던 도착 수량이 다르면 거절하고, 다 온 반품은 도착과 검수를 한 트랜잭션으로 저장한다.
- 도착·검수 권한은 `inventory.stock.operate`, 조회 권한은 `order.claim.read`.
- 검수는 모든 수량이 도착한 뒤(또는 미도착으로 닫은 뒤)에만 보낸다. 덜 왔으면 도착만 기록한다.
- 보류가 하나라도 있으면 환불하지 않고 CS 로 넘어간다. 없으면 반품은 환불, 교환은 교환품 출고까지 이어진다.
- 옛 물류앱 반품 화면(F7, `/customer-returns`)의 동작은 바뀌지 않는다.
- 이미 있는 상세 창(보류 정산, 선환불, 회수 다시 접수, 미도착 닫기 등)은 그대로 열려야 한다.
- 화면 문구에 노랑·주황 강조 금지. 특수 인용부호(« » 「 」 『 』) 금지. 설명 주석·이슈 번호 주석 금지. 논리 단위 사이 빈 줄, 한 줄 for-if 금지.
- core 규칙: Controller → Service → Reader, `db.query.*`·`any`·`as` 금지, `dbService.run(async (trx) => …, tx)`.
- 테스트는 바뀐 파일의 스펙만, 항상 `--maxWorkers=2`. DB 통합 스펙은 작성만 하고 로컬에서 돌리지 않는다. 기본 게이트(`verification-gates.yml`)는 DB 없이 돌아 이 스펙을 건너뛰므로, 반품 폴더는 `customer-return-integration.yml` 이 따로 띄운 Postgres 에서 돌린다. 로컬 서버를 띄우거나 끄지 않는다.
- 커밋 메시지에 공동저자 줄을 넣지 않는다. push 하지 않는다.

## 화면이 하는 일

**웹 목록** 조건: 요청일(오늘·일주일·한달·3개월·전체, 기본 3개월), 종류(전체·반품·교환), 상태, 검색어. 상태 선택지와 bucket: 입고할 것 `receiving`(기본), 입고처리 끝남 `processed`, 확인 필요(N) `attention`, 진행 중 전체 `open`, 완료·취소 `closed`, 상태 전체 `all`. 표는 시안 순서대로 선택·종류·주문번호·고객·상품명·회수수량·사유·회수 송장·요청일·상태·입고처리. 줄을 누르면 지금처럼 상세 창이 열린다. 기존의 확인 필요 배지와 처리 기한은 상태 칸 안에 남긴다.

**웹 입고처리 창** 반품마다 접수·받은 수량(남은 수량이 미리 채워짐)·불량·보류·양품. 결과 문장과 버튼 글자는 시안과 같다.

**앱** 목록에서 회수 송장이나 상품을 찍어 연다. 상품을 찍는 동안 입력칸·상품·수량만 보이고, 다 찍으면 입력칸 대신 큰 버튼 하나가 나온다. 불량·보류와 덜 온 경우는 작은 창으로 묻는다.

## Review Focus

- 응답이 끊긴 도착을 다시 보낼 때: 같은 키·같은 수량으로 보내 두 번 입고되지 않는다. 결과를 모르는 동안 수량을 고칠 수 없다. (Task 2, 3)
- 도착은 됐고 검수만 실패: 다시 누르면 검수만 보낸다. (Task 2, 3)
- 여러 건 중 하나만 실패: 성공한 것은 창에서 빠지고 실패한 것만 까닭과 함께 남는다. (Task 2)
- 받을 창고가 여럿이거나 없는 반품: 여럿이면 고르게 하고, 없으면 까닭을 보이고 보내지 않는다. (Task 1, 2)
- 3개월보다 오래된 진행 중 반품: 홈·통계 숫자를 눌러 들어온 목록의 건수가 그 숫자와 같다. (Task 2)

---

### Task 1: core 목록 조건과 받을 창고 조회

**Files:**
- Modify: `apps/core/src/modules/sales-order/customer-return/dto/list-customer-returns.dto.ts`, `customer-return.reader.ts`, `customer-return.service.ts`, `customer-returns.controller.ts`
- Test: `customer-return.reader.spec.ts`, `customer-return.reader.integration.spec.ts`, 새 `dto/list-customer-returns.dto.spec.ts`

**Interfaces — Produces:**
- `CUSTOMER_RETURN_BUCKETS = ['receiving', 'processed', 'open', 'attention', 'closed', 'all']`. 기본값은 `open` 그대로.
  - `receiving`: expected·arrived / `processed`: inspected·held·refund_pending·settled / `closed`: settled·cancelled / `all`: 전부
- 쿼리 `kind?: 'return' | 'exchange'`, `requestedFrom?: string` (`YYYY-MM-DD`, 한국 날짜의 0시부터. 달력에 없는 날짜는 400)
- `CustomerReturnListItem` 에 `expectedQty: number`, `arrivedQty: number`, `lines: Array<{ productName: string; quantity: number }>` 추가
- `GET /admin/customer-returns/:id/receiving-warehouses` → `Array<{ id: string; name: string }>`, 권한 `order.claim.read`

- [ ] **Step 1: 실패하는 테스트.** DTO: 새 bucket 여섯 값 통과, `kind=foo`·`requestedFrom=2026-02-30`·`requestedFrom=12-01` 거절. reader 통합: bucket 별 상태 집합, `kind` 와 `requestedFrom` 이 `total` 과 페이지에 함께 걸림(한국시간 자정 직전·직후 두 건), `attentionCount` 는 조건과 무관, 줄 둘인 반품의 `lines` 순서. 받을 창고: (a) 이미 도착한 창고가 있으면 그 하나, (b) 창고 배송이면 그 주문을 배송완료한 창고들, (c) 공급처 배송이면 정한 목적지 하나, 목적지가 없거나 공급처 배송이 확인되지 않았으면 빈 배열, (d) 혼합이면 목적지이면서 배송완료한 창고일 때만, (e) 없는 반품은 404.
- [ ] **Step 2:** `npx jest --maxWorkers=2 apps/core/src/modules/sales-order/customer-return/dto/list-customer-returns.dto.spec.ts` 가 실패하는지 본다.
- [ ] **Step 3: 구현.** `receiving`·`open`·`attention` 은 지금의 메모리 정렬 갈래, `processed`·`closed`·`all` 은 SQL 페이지 갈래에 상태 집합만 바꿔 쓴다. `CustomerReturnReader.listReceivingWarehouses(id: string, tx?: DbTx)` 의 판정은 `CustomerReturnReceivingManager.assertReceivingWarehouse` 가 받아 주는 창고와 정확히 같아야 한다. 이름순 정렬.
- [ ] **Step 4:** 단위 스펙 두 개 통과, 바뀐 파일 eslint, `npm run type-check` 에러 0.
- [ ] **Step 5:** Commit `[core] 반품 목록: 종류·요청일·입고할 것으로 거르고, 받을 수 있는 창고를 알려 준다`

### Task 2: 관리자 웹 목록과 입고처리 창

**Files:**
- Modify: `apps/admin-web/src/lib/types/dto/customer-returns.ts`, `lib/api/domains/customer-returns/index.ts`, `lib/services/customer-returns/{mutations,queries,query-keys}.ts`, `features/cs/return-exchange/template/index.tsx`, `features/cs/return-exchange/components/customer-returns-table/index.tsx`, `features/main/template/MainTemplate.tsx`(+spec), `features/statistics/template/overview.tsx`
- Create: `features/cs/return-exchange/receive-form.ts`(+`.spec.ts`), `features/cs/return-exchange/components/receive-dialog/index.tsx`(+`index.render.spec.tsx`), `components/customer-returns-table/index.render.spec.tsx`
- 시안: `.superpowers/mockup/Main.dc.html`, `.superpowers/mockup/WebReceive.dc.html`

**Interfaces**
- Consumes: Task 1 의 쿼리·칸·라우트.
- Produces:

```ts
export type ReceiveEntry = { received: number; rejected: number; held: number };
export type ReceiveForm = Record<string, ReceiveEntry>; // 키: 반품 항목 id
export type ReceiveOutcome = 'none' | 'short' | 'held' | 'exchange' | 'exchange_released' | 'refund';
export function startReceiveForm(view: CustomerReturnView): ReceiveForm;
export function editReceiveEntry(view: CustomerReturnView, form: ReceiveForm, itemId: string, change: Partial<ReceiveEntry>): ReceiveForm;
export function receiveOutcome(view: CustomerReturnView, form: ReceiveForm): ReceiveOutcome;
export function arrivalItems(form: ReceiveForm): Array<{ customerReturnItemId: string; quantity: number }>;
export function inspectionItems(view: CustomerReturnView, form: ReceiveForm): Array<{ customerReturnItemId: string; accepted: number; rejected: number; held: number }>;
```

훅 `useRecordCustomerReturnArrival`·`useRecordCustomerReturnInspection`(`.permission = ['inventory.stock.operate']`), `useCustomerReturnReceivingWarehouses(id)`.

- [ ] **Step 1: `receive-form.spec.ts`.** 기대 4·도착 2 → 받은 수량 2 로 시작. 받은 수량은 남은 수량을, 불량+보류는 온 수량을 넘지 못한다. 하나라도 덜 오면 모든 불량·보류가 0 이 되고 `short`. 새로 받은 것이 없고 덜 왔으면 `none`. 모두 이미 도착했으면 `arrivalItems` 는 빈 배열이고 결과는 `refund`. 미도착으로 닫은 반품은 도착한 수량만으로 검수하고 `short` 가 아니다. 보류 1 이면 `held`. 교환이고 `exchangeReleasedAt` 이 있으면 `exchange_released`.
- [ ] **Step 2:** 실패를 보고 `receive-form.ts` 를 구현한다. 실행: `cd apps/admin-web && npx jest --maxWorkers=2 receive-form` (이 앱의 실제 테스트 명령은 `npm run test:admin-web` 정의를 따른다).
- [ ] **Step 3: 창의 렌더 스펙과 구현.** 버튼 글자: 한 건이면 `받은 만큼만 기록`·`입고처리하고 CS로 넘기기`·`입고처리하고 교환품 보내기`·`입고처리하고 환불하기`, 교환품이 이미 나갔으면 `입고처리`, 여러 건이면 `N건 입고처리`. `none` 이 있으면 버튼을 막는다. 반품마다 순서대로 도착 → 검수를 보내고, 도착할 것이 없으면 검수만 보낸다. 반품마다 멱등키 하나를 창을 여는 동안 붙잡는다. 결과를 모르는 실패(응답 없음·5xx)면 그 반품 칸을 잠그고 `결과를 확인하지 못했어요. 다시 눌러 주세요` 를 보이며, 다시 누르면 같은 본문·같은 키로 보낸다. 도착이 끝난 반품은 검수부터 다시 보낸다. 4xx 면 서버 문구를 보이고 상세를 다시 읽는다. 성공한 반품은 창에서 빠지고, 모두 끝나면 창을 닫고 토스트를 띄운다. 받을 창고가 하나면 글자, 여럿이면 선택칸, 없으면 `배송을 확인하거나 반품 목적지를 먼저 정해 주세요` 와 함께 버튼을 막는다. 보내는 중에는 닫히지 않는다. 결과를 모르는 반품이 남은 채 닫으려 하면 닫되 목록과 상세를 다시 읽는다. 스펙은 위 동작을 각각 하나씩 확인한다.
- [ ] **Step 4: 목록.** 시안 모양으로 바꾼다. 조건은 URL(`bucket`·`q`·`kind`·`period`)에 두고 검색을 눌러야 적용된다. 줄 입고처리 버튼과 `선택 입고처리 N건`은 expected·arrived 만, 권한 게이트는 이 앱의 `run={…}` 방식. 상태 글자: 일부만 도착한 arrived 는 `덜 도착`. 회수수량은 입고할 것이면 남은 수량(남은 것이 0 이면 접수 수량), 그 밖은 접수 수량. 페이지 넘김 유지. 렌더 스펙: 기본 요청이 `bucket=receiving` 과 3개월 전 한국 날짜, 검색 전에는 요청이 바뀌지 않음, 체크한 두 건이 창에 열림, 줄을 누르면 상세가 열리고 체크·버튼은 상세를 열지 않음.
- [ ] **Step 5:** 홈·통계의 반품 링크를 그 숫자와 같은 조건(`bucket=open&period=all`, 확인 필요는 `bucket=attention&period=all`)으로 바꾸고 스펙을 맞춘다.
- [ ] **Step 6:** 바뀐 스펙과 게이트 스펙(`mutation-guard.gate`, `screen-access.gate`, `pii-screens.gate`) 통과, admin-web 타입 검사, eslint.
- [ ] **Step 7:** Commit `[admin-web] 반품·교환 관리: 목록에서 바로 입고처리하고 불량·보류·덜 온 수량을 적는다`

### Task 3: 물류앱 보내기 로직을 훅으로 꺼내기

**Files:**
- Create: `native/warehouse-app/src/domains/customer-returns/useReturnSubmit.ts`(+`.test.tsx`)
- Modify: `native/warehouse-app/src/station/returns/ReturnWork.tsx`

**Interfaces — Produces:**

```ts
export type SubmitPending = { stage: 'arrival'; then: 'inspect' | 'short' } | { stage: 'inspection' };
export type SubmitResult =
  | { kind: 'done'; view: ReturnView; items: ReturnType<typeof inspectionBody> }
  | { kind: 'short' }
  | { kind: 'uncertain' }
  | { kind: 'rejected'; error: unknown; latest: ReturnView | null } // null: 다시 읽지도 못함
  | { kind: 'ignored' }; // 이미 보내는 중
export function useReturnSubmit(opened: ReturnView, warehouseId: string): {
  view: ReturnView;
  busy: boolean;
  pending: SubmitPending | null;
  submit(tally: Tally, then: 'inspect' | 'short', onArrived: (next: Tally) => void): Promise<SubmitResult>;
  retry(): Promise<SubmitResult>;
};
```

- [ ] **Step 1: 훅 테스트.** 도착 → 검수 순서와 본문. 새로 찍은 것이 없으면 검수만. `short` 면 도착만. 도착 응답이 끊기면 `uncertain`, `retry()` 가 같은 키·같은 본문을 보내고 이어서 검수한다. 검수 응답이 끊기면 `retry()` 는 검수만 보낸다. 4xx 면 다시 읽은 반품을 돌려준다. 동시에 두 번 부르면 두 번째는 `ignored`.
- [ ] **Step 2:** `ReturnWork.tsx` 의 `send`·`fail`·`reread`·`arrivalsInFlight` 를 훅으로 옮기고 화면은 결과에 따라 지금과 같은 소리·문구·이동을 한다. `ReturnWork.test.tsx` 는 고치지 않고 통과해야 한다.
- [ ] **Step 3:** `cd native/warehouse-app && npx vitest run --maxWorkers=2 src/domains/customer-returns src/station/returns` 와 `npx tsc -b` 통과.
- [ ] **Step 4:** Commit `[물류앱] 반품: 도착과 검수 보내기를 화면에서 꺼내 함께 쓴다`

### Task 4: 물류앱 새 반품 화면

**Files:**
- Create: `native/warehouse-app/src/returns/ReturnsPage.tsx`, `ReturnPick.tsx`(목록), `ReturnReceive.tsx`(찍기), `ReturnAskDialogs.tsx`(작은 창 셋), `returns.css`(필요할 때만), `ReturnsPage.test.tsx`
- Modify: `native/warehouse-app/src/app/routeTree.tsx`(`/returns`), `native/warehouse-app/src/ship/ShipHome.tsx`(+test)
- 시안: `.superpowers/mockup/AppList.dc.html`, `AppWork.dc.html`, `AppDone.dc.html`. "시안용 스캔" 줄은 만들지 않는다.

**Interfaces — Consumes:** `useReturnSubmit`(Task 3), `useReceivingReturns`·`fetchReturn`, `receivingStageOf`, `tally.ts`, `RETURN_REASON_LABELS`, `RETURN_GOODS_KEY`.

- [ ] **Step 1: `ReturnsPage.test.tsx`** (서버 대역은 `station/returns/__fixtures__/returnsServer.ts`). 확인할 것:
  - 목록 제목 `반품 N건`, 줄에 상품 이름·가린 고객명·종류·남은 수량. 덜 온 반품은 `나머지 기다리는 중`.
  - 회수 송장을 찍으면 그 반품이 열리고 상품은 세지 않는다. 한 건에만 있는 상품을 찍으면 열리면서 1개로 센다. 두 건에 있으면 `누구의 반품인가요?` 와 두 줄, 고르면 1개로 센다. `전체 보기` 로 돌아간다. 없는 바코드는 오류 문구와 오류음.
  - 입력칸에 주문번호를 쳐도 찾는다(바코드로 0건이면 `q` 로 한 번 더).
  - 다 찍기 전에는 큰 버튼이 없고 `안 찍고 전부 채우기`, 하나라도 새로 찍었으면 `이것만 왔어요`. 다 찍으면 입력칸이 사라지고 버튼 하나.
  - 버튼 글자 `입고하고 환불하기`·`입고하고 교환품 보내기`·`입고하고 CS에 넘기기`, 교환품이 이미 나갔으면 `입고하기`. F10 과 클릭이 같다.
  - `상태가 안 좋은 상품이 있어요` → 상품이 둘 이상이면 고르기, 하나면 바로 수량. 불량과 `잘 모르겠어요`(보류)의 합은 온 수량을 넘지 못한다. 상품 줄에 `불량 1 · 보류 1`.
  - `이것만 왔어요` → `N개가 안 왔어요` 확인 뒤 도착만 보낸다. 표시해 둔 불량·보류는 보내지 않는다.
  - 결과를 모르면 `결과를 확인하지 못했어요` 와 `다시 보내기` 만 남고 스캔이 수량을 바꾸지 않는다. 거절되면 서버 문구와 함께 다시 읽은 반품을 연다. 끝난 반품이면 목록으로 간다.
  - 끝나면 목록으로 가고 `… 님 반품을 입고처리했어요` 와 `양품 N개는 적치에서 선반에 넣어 주세요`. 적치 목록을 다시 읽는다.
  - Esc: 작은 창이 있으면 창만, 찍기 화면이면 목록, 목록이면 메뉴. 보내는 중에는 막는다. 작은 창이 열린 동안 스캔은 세지 않고 오류음.
  - 미도착으로 닫은 반품은 온 수량만으로 바로 버튼이 나온다.
- [ ] **Step 2:** 실패를 보고 구현한다. 창고가 정해지지 않았으면 `WarehousePicker`. 오른쪽 위 계정 표시는 적치 화면과 같은 부품. 스캐너·작은 창 초점·Esc 는 `stock/PutawayView.tsx` 의 방식을 따른다.
- [ ] **Step 3:** 메뉴 4번을 `/returns` 로 켠다. 설명 `돌아온 상품을 찍어 입고해요`, 오른쪽에 받을 반품 수(적치와 같은 모양), 0 건이면 설명을 `받을 반품이 없어요`. `ShipHome.test.tsx` 를 맞춘다.
- [ ] **Step 4:** `npx vitest run --maxWorkers=2 src/returns src/ship/ShipHome.test.tsx src/app/router.test.tsx`, `npx tsc -b`, eslint 통과.
- [ ] **Step 5:** Commit `[물류앱] 메뉴 4번 반품: 송장이나 상품을 찍어 입고하고, 불량과 덜 온 것은 필요할 때만 묻는다`
