# 입고 이력을 입출고 목록으로 합치기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. 태스크마다 구현 → Codex 리뷰(읽기 전용) → 반영 → 커밋.

**Goal:** 관리자 웹의 입고 이력 탭과 적치 창을 없애고, 입출고 목록에서 입고 상세와 선반에 안 넣은 물건을 본다.

**Architecture:** core 는 이미 있는 조회 세 개(`GET /inbound/work-logs`, `GET /inbound/putaway/pending`, `GET /inbound/receipts`)와 입출고 목록 조회에 화면이 쓸 필드만 더한다. 관리자 웹은 입고 상세를 `ReceiptDetail` 하나로 다시 만들어 입출고 목록에서 연다. 입고 이력 탭과 그 부속 코드는 지운다.

**Tech Stack:** NestJS + Drizzle(core), Next.js + TanStack Query + jest(관리자 웹)

**Spec:** 이 문서의 정한 것 절. 사용자와 시안으로 합의한 내용이다(이슈 #1993).

## 정한 것 (Spec)

1. 입고 이력 탭을 없앤다. 입출고 목록(`/inventory/status/events`)에서 입고 줄이나 그 줄의 `상세` 단추를 누르면 오른쪽에 입고 상세가 열린다. 다른 화면으로 옮겨 가지 않는다.
2. 입고 상세: `입고 일시`·`들어온 곳`(`직접 입고`/`발주 입고`/`선적 상자 입고`)·`작업자`·`총 수량`(`20개`), `함께 입고한 상품 N개`, `작업 로그`.
   - 누른 줄의 상품은 파란 테두리(`#1c84c6`)로 표시한다. 취소 창은 저절로 열리지 않는다.
   - 상품 줄: 상품명, 옵션명, 상태 글, 메모. 상태 글은 아래 5번.
   - 단추는 `회송`·`취소`·`메모`. 적치 단추는 없다. 선적 상자 입고는 `메모`만 두고 `선적 상자 입고는 물류앱에서 상자째 취소해요` 를 보인다.
   - 작업 로그는 그 입고의 기록만. 칸은 `일시`·`작업`·`옵션명`·`수량`·`선반`. 영어 상태값과 Invalid Date 가 나오지 않는다. 되돌린 적치는 작업 칸에 `적치(취소됨)`.
3. 관리자 웹에서 적치하지 않는다. 적치 창을 지운다. 적치는 물류앱에서 한다.
4. 입출고 목록에 `적치` 줄과 `선반에 안 넣은 것만` 체크를 둔다. 켜면 바로 바뀐다.
   - 기간과 상관없이 전부, 오래된 것부터. 기간 칸과 구분 칸은 잠긴다(구분은 `입고`). 기간 옆에 `날짜와 상관없이 모두 보여 줘요`.
   - 칸: `입고일`·`지난 날`(`오늘` 또는 `5일`)·`상품명`·`옵션명`·`들어온 곳`·`아직 안 넣은 수량`(`12 / 50`, 앞이 굵게)·`정해진 선반`(없으면 `없음`)·`입고 상세`.
   - 목록 위 글 `오래된 것부터 · 선반에는 물류앱 적치에서 넣어요`. `선택 취소` 단추와 체크박스는 없다.
   - 비면 `선반에 안 넣은 물건이 없어요`. 상품명 검색은 그대로 된다.
5. 상품 줄 상태 글
   - 전부 취소: `10개 · 취소됨`
   - 전부 회송: `10개 · 모두 회송함`
   - 선반에 바로 입고: `10개 · Z-02-09 선반에 넣음`
   - 입고존에 남음: `5개 · 아직 선반에 안 넣었어요`, 일부 적치면 `5개 · 2개 넣음 · 3개는 아직 선반에 안 넣었어요`
   - 입고존에서 다 넣음: `5개 · 선반에 모두 넣음`
   - 일부 회송이면 수량 바로 뒤에 ` · 2개 회송` 을 붙인다.
6. 적치한 입고의 취소 창: `이미 2개를 적치해서 취소할 수 없어요` 아래에 `오늘 적치한 것은 물류앱에서 적치를 취소한 뒤 입고를 취소할 수 있어요`. 취소 규칙 자체는 바꾸지 않는다.
7. 입출고 목록의 위치 칸은 입고 기본 자리를 `입고존` 으로 보인다. 입고 줄의 메모 칸은 그 줄의 메모, 없으면 지금 규칙(`eventMemo`). 적치 이동 줄의 메모는 `물류앱 적치에서 취소하는 기록이에요`, 회송 줄은 `회송 기록은 취소할 수 없어요`.
8. 왼쪽 메뉴 `상품 입출고`: `입출고 목록`(새로), `입고 대기`(`입고 관리` 에서 이름 바꿈), `기기 확인할 일` 순서. 재고 현황 안의 입출고 목록 링크는 그대로 둔다.
9. `/inventory/inbound` 는 탭 없이 입고 대기만 보인다. 제목 `입고 대기`, 부제 `주문해 두고 아직 다 받지 못한 발주입니다.`
10. 옛 주소 `/inventory/inbound?tab=history…` 는 `/inventory/status/events` 로 보낸다. `warehouseId`·`receiptId`·`lineId` 는 이어 준다. `receiptId` 로 들어오면 상세가 바로 열린다.
11. 범위가 아닌 것: 물류앱 화면, 발주 입고·선적 상자 입고에 선반 칸 넣기, 적치 취소 규칙, DB 마이그레이션.

## Global Constraints

- DB·도커·로컬 서버를 켜지 않는다. 푸시·PR·배포·라이브 데이터 변경을 하지 않는다. 커밋은 로컬에만 한다.
- 테스트는 바꾼 스펙만 `--maxWorkers=2` 로. 전체 테스트를 돌리지 않는다.
- 코드·커밋·문서에 외부 물류 프로그램 이름, 테넌트 값, Claude 공동저자 줄을 넣지 않는다. 이슈 번호를 주석에 적지 않는다.
- 설명 주석을 달지 않는다(로직을 알 수 없을 때만 한 줄). 특수 인용부호(겹화살괄호·낫표)를 쓰지 않는다.
- 논리 단위 사이와 return 앞에 빈 줄. 한 줄 for-if 금지.
- `any`·`as` 캐스팅 금지. core 조회는 `db.query.*`·`with` 금지, 공개 메서드는 `tx?: DbTx` 를 마지막에 받고 `dbService.run` 을 쓴다.
- 화면 색은 있는 것만: 파랑 `#1c84c6`, 회색 테두리, 안내 글 `#6b7280`. 알약 배지, 주황·노랑 강조 금지. 강조는 굵기로.
- `apps/admin-web/node_modules` 는 심볼릭 링크다. `git add` 하지 않는다. 파일을 하나씩 지정해 add 한다.
- 물류앱(`native/warehouse-app`)이 같은 API 를 쓴다. 응답 필드는 더하기만 하고 있던 필드의 뜻을 바꾸지 않는다.

## Review Focus

- 한 입고에 상품이 여럿일 때 입고 로그는 회차당 한 줄이고 상품이 없다: 옵션명은 `상품 3개`, 한 상품이면 그 옵션명.
- 200건이 넘는 적치 대기: 다음 쪽까지 읽어 건수와 뒤쪽 줄이 빠지지 않는다.
- 상세가 열린 채 취소·회송하면 상세와 뒤 목록이 함께 바뀐다.
- 필터를 켰다 끄면 전에 고른 체크가 남아 선택 취소로 이어지지 않는다.
- 주소의 `receiptId` 가 없는 입고면 `입고 기록을 찾지 못했어요` 를 알리고 주소를 정리한다.

---

### Task 1: core 응답에 화면이 쓸 필드 더하기

**Files:**
- Create: `apps/core/src/modules/inventory/shared/location/place-name.ts` (`movement/services/shelf-history.reader.ts` 의 `placeName` 을 옮기고 그 파일은 import 한다)
- Modify: `inbound/controllers/inbound.controllers.ts`, `inbound/services/inbound.service.ts`, `inbound/services/inbound-putaway.reader.ts`, `inbound/dto/putaway-pending.dto.ts`, 회차 이력 라인 DTO, `stock-projection/services/{stock-projection.reader,stock-event-list}.ts`, `stock-projection/dto/stock-event-list.dto.ts` (모두 `apps/core/src/modules/inventory/` 아래)
- Test: `inbound.controllers.spec.ts`, `inbound-putaway.reader.spec.ts`, `stock-event-list.spec.ts`, 통합 스펙 `inbound-receipt-history.integration.spec.ts`(가드 있음, 실행하지 않고 작성만)

**Interfaces — Produces:**
- `GET /inbound/work-logs?receiptId=<uuid>`: UUID 가 아니면 400. 항목에 `skuName: string | null`, `fromLocationName: string | null`, `toLocationName: string | null`, `canceledAt: Date | null` 을 더한다. 이름은 `placeName` 규칙(입고 기본 자리는 `입고존`).
- `GET /inbound/putaway/pending` 항목에 `receiptId: string`, `receivedQty: number`(입고 라인 수량).
- `GET /inbound/receipts` 라인에 `isStagingOrigin: boolean`. 선반 이름은 이미 있는 `originLocationCode` 를 쓴다.
- 입출고 목록 항목에 `locationName: string | null`(`placeName` 규칙). `locationCode` 는 그대로.

- [ ] 컨트롤러 스펙: `receiptId` 를 서비스에 넘긴다 / 잘못된 UUID 는 BadRequestException
- [ ] 리더 스펙: pending 항목에 `receiptId`, `receivedQty` 가 실린다. `toStockEventListRows` 가 `locationName` 을 그대로 싣는다
- [ ] 통합 스펙: 두 회차를 만들고 `receiptId` 로 부르면 그 회차 로그만 오고 `toLocationName` 이 `입고존` 이다
- [ ] 실패 확인 → 구현 → `npx jest --maxWorkers=2 <바꾼 스펙>` 통과, `npx tsc --noEmit -p apps/core/tsconfig.app.json` 에러 0
- [ ] Commit: `[core] 입고 작업 로그를 회차별로 읽고 적치 대기에 회차와 입고 수량을 싣는다`

### Task 2: 관리자 웹 입고 상세 다시 만들기

**Files:**
- Create: `apps/admin-web/src/features/inventory/inbound/components/receipt-detail/index.tsx`, `index.render.spec.tsx`
- Create: `apps/admin-web/src/features/inventory/inbound/lib/receipt-text.ts`, `receipt-text.spec.ts`
- Modify: `lib/types/dto/inventory.ts`, `lib/services/inventory/{queries,mutations}.ts`, `features/inventory/inbound/lib/receipt-line-cancel.ts`(+spec), `line-action-menu/cancel-dialog.tsx`(+spec)

**Interfaces — Produces:**
- `ReceiptDetail({ warehouseId: string; receiptId: string; lineId?: string | null; onClose: () => void })` — 스스로 `useInboundReceipts({ warehouseId, receiptId, status: 'all', limit: 1 })` 와 `useInboundWorkLogs({ warehouseId, receiptId, limit: 100 })` 를 부른다. 회차가 없으면 `toast.error('입고 기록을 찾지 못했어요')` 뒤 `onClose()`. 조회 실패는 상세 안에 `LoadError`(다시 시도)로 보인다.
- `SOURCE_LABELS: Record<InboundReceiptLineDto['source'], string>`, `lineStateText(line): string`(정한 것 5), `workLogRows(logs, lines): { id; at; work; name; quantity; shelf }[]`
- DTO: `InboundReceiptHistoryDto.actorId: string | null`, 라인 `pendingQty`·`originLocationCode`·`isStagingOrigin`, `InboundWorkLogDto` 를 서버 응답(`timestamp`, `reason`, `skuName`, `fromLocationName`, `toLocationName`, `canceledAt`)에 맞춘다. `occurredAt`·`memo`·`locationId`·`createdAt` 은 서버가 주지 않으므로 지운다. `InboundWorkLogsQuery.receiptId`.

작업 로그 줄: 시간순(오래된 것부터), 일시는 `occurredText`. 선반은 `toLocationName`, 회송·취소는 `fromLocationName`, 없으면 `-`. 단, 회차의 상품이 하나이고 입고 로그의 `toLocationName` 이 없으면 그 라인의 `originLocationCode`.
회송·메모·발주 입고 취소 뒤에도 `inventoryQueryKeys.stocks` 를 무효화해 뒤 목록이 바뀌게 한다(`useCancelInbound` 는 이미 한다).
표와 단추는 `list-styles` 의 `LIST_FORM_TABLE`·`LIST_TABLE`·`LIST_SMALL`·`CS_TITLE` 을 쓴다. 취소된 라인의 단추는 비활성. 권한은 지금처럼 `canRun(useX)`.

- [ ] `receipt-text.spec.ts`: 정한 것 5의 문구 여섯 가지와 일부 회송, 로그의 `상품 3개`·`적치(취소됨)`·선반 규칙
- [ ] 렌더 스펙: 누른 줄만 파란 테두리 / 취소 창이 저절로 열리지 않음 / `적치` 단추 없음 / `posted`·`Invalid Date` 없음 / 선적 상자 입고는 메모만 / 로그 요청에 `receiptId` / 없는 회차면 알림과 `onClose` / 권한이 없으면 단추 없음
- [ ] 취소 창 스펙: 정한 것 6의 두 문장
- [ ] 실패 확인 → 구현 → 바꾼 스펙 통과
- [ ] Commit: `[admin-web] 입고 상세: 그 입고의 기록만 한글로 보여 준다`

이 태스크에서 옛 `history-tab` 은 지우지 않는다. 바뀐 타입 때문에 깨지는 곳만 맞춘다.

### Task 3: 입출고 목록에서 상세와 안 넣은 물건 보기

**Files:**
- Modify: `apps/admin-web/src/features/inventory/status/components/events/index.tsx`(+`index.render.spec.tsx`), `status/utils/event-row.ts`(+spec), `status/components/filter-box/index.tsx`(`DateRange`·`Select` 에 `disabled?: boolean`)
- Create: `status/components/events/pending-table.tsx`
- Modify: `lib/api/domains/inventory/inbound.client.ts`, `lib/services/inventory/{queries,query-keys}.ts`, `lib/types/dto/inventory.ts`

**Interfaces:**
- Consumes: Task 2 의 `ReceiptDetail`, `SOURCE_LABELS`. Task 1 의 `locationName`, `receivedQty`, `receiptId`.
- Produces: `inboundClient.putawayPending({ warehouseId, cursor? })`, `usePutawayPending(warehouseId, { enabled })` — `nextCursor` 가 null 이 될 때까지 읽어 `PutawayPendingItemDto[]` 를 돌려준다. 키는 `['inbounds', 'putaway-pending', warehouseId]`. `PendingTable({ warehouseId, search, onDetail })`. `receiptHref` 는 지운다.

상품명 검색은 받은 목록에서 `productName`·`skuName` 을 대소문자 없이 거른다. 한 쪽 20개. 지난 날은 KST 날짜 차이. 체크를 바꾸면 고른 줄·확인 창·쪽을 비운다. 저장 중(`save.busy`)에는 체크를 바꿀 수 없다.
주소의 `receiptId`·`lineId` 로 들어오면 상세를 연다. 닫으면 주소에서 그 둘만 지운다.

- [ ] 스펙: 입고 줄·`상세` 단추를 누르면 상세가 열리고 링크는 없다 / 취소된 입고 줄도 열린다 / 입고가 아닌 줄은 열리지 않는다 / 위치에 `입고존` / 메모 규칙(정한 것 7)
- [ ] 스펙: 필터를 켜면 기간·구분이 잠기고 정한 것 4의 칸과 문구가 보인다 / 두 쪽을 합쳐 건수가 맞다 / 검색이 걸러진다 / 빈 문구 / 조회 실패는 `LoadError` / 켰다 끄면 고른 줄이 비어 있다
- [ ] 스펙: 주소로 들어오면 상세가 열리고 닫으면 주소가 정리된다
- [ ] 실패 확인 → 구현 → 바꾼 스펙 통과
- [ ] Commit: `[admin-web] 입출고 목록: 입고 상세를 바로 열고 선반에 안 넣은 것만 볼 수 있다`

### Task 4: 입고 대기만 남기고 메뉴와 옛 코드 정리

**Files:**
- Modify: `app/(admin)/inventory/inbound/page.tsx`, `features/inventory/inbound/template/index.tsx`, `lib/utils/menu.ts`(+spec), `features/main/quick-actions/quick-actions.config.tsx`, `hooks/table/query/use-inbound-pending-table-query.ts`(주석만), `detail-selection-model.ts`(+spec)
- Delete: `inbound/components/history-tab/`, `line-action-menu/putaway-dialog.tsx`, `hooks/table/{columns,filters,query}/use-inbound-history-table-*`, `usePutaway`, `inboundClient.putaway`, 쓰지 않게 된 `PutawayRequestDto`·`selectReceiptById`
- Create: `features/inventory/inbound/lib/history-redirect.ts`, `history-redirect.spec.ts`

**Interfaces — Produces:** `historyRedirect(params: Record<string, string | string[] | undefined>): string | null` — `tab` 이 `history` 가 아니면 null. 페이지(서버 컴포넌트)가 받아 `redirect()` 한다.

메뉴 id 는 `inventory-stock-events`(경로 `/inventory/status/events`). `getActiveMenuAndItem('/inventory/status/events')` 가 이 id 를, `/inventory/status` 는 지금처럼 `inventory-status` 를 돌려준다.

- [ ] 스펙: `historyRedirect` 세 가지(탭 없음 → null, 세 값 이어 주기, 다른 값 버리기) / 메뉴 순서·이름·활성 항목
- [ ] 실패 확인 → 구현 → 바꾼 스펙과 `screen-access.gate`·`mutation-guard.gate`·`pii-screens.gate` 스펙 통과
- [ ] `(cd apps/admin-web && npx tsc --noEmit)` 에러 0, 지운 이름이 `git grep` 에 남지 않음
- [ ] Commit: `[admin-web] 입고 대기: 입고 이력 탭과 적치 창을 없애고 메뉴에 입출고 목록을 둔다`
