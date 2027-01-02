# 물류앱 발주 입고·적치 화면 개편 (계획 2c) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 스테이션의 발주 입고 검수와 입고기본존 적치를 시안대로 계획 2a 의 `WorkFrame` 틀로 옮긴다. 발주 입고는 찍을 때마다 1개씩 세고 숫자 키패드로 고치며, 지금 받는 상품의 라벨을 받은 수만큼 뽑는다. 적치는 올릴 상품이 정해져 있고 선반을 찍는 순간 전량이 올라간다.

**Architecture:** 발주 입고의 세는 상태는 새 순수 모듈 `domains/inbound/poTally.ts` 가 들고, 새 화면 `station/inbound/PoReceiveWork.tsx` 가 그린다. 서버 호출은 지금 검수 API(`POST /purchase-orders/:poId/inspections`) 한 번 그대로다. 적치는 새 화면 `station/inbound/PutawayWork.tsx` 가 지금 적치 API(`POST /inbound/putaway`)·적치 취소 API(`POST /inbound/putaway/cancel`)를 부른다. core 는 응답에 칸만 더한다(마이그 없음).

**Tech Stack:** Tauri 2 + React 19, TanStack Query, Tailwind v4, vitest + Testing Library. core 는 NestJS + Drizzle, jest.

**Spec:** 채팅에서 확정한 캔버스 시안 `물류앱 새 구조 시안`(저장소에 링크 없음)의 보드 `NewInbound`(발주 입고 · 시안대로, 키패드·라벨 출력·토스트까지 눌러 볼 수 있는 판)와 `NewPutaway`(적치 · 시안대로). 비교용 `NowInbound`·`NowPutawayList`·`NowPutawayShelf` 는 지금 화면이다. 확정 사항:
- 발주 입고 위: 큰 스캔 칸, 옆에 한 줄 meta 와 큰 문장 `상품을 찍으세요`.
- 왼쪽: `이 발주로 올 상품 · 받은 수 / 올 수`, 머리에 발주 전체 `받은 수 / 올 수` 큰 숫자. 줄마다 사진, 상품명, `바코드 · 평소 선반 A-01-08`, 오른쪽 `받은 수 / 올 수`. 지금 줄은 굵은 테두리, 다 받은 줄은 흐리게 `다 받음`. 목록 아래 버튼 `덜 왔어요` · `방금 찍은 것 되돌리기` · `받은 만큼만 입고 끝내기`.
- 오른쪽 `지금 받는 상품`: 큰 사진, 이름, `−` [받은 수] `+`. 가운데 숫자를 누르면 아래에 숫자 키패드(1~9, 지우기, 0, 확인)가 열리고, 열고 처음 누른 숫자가 수를 새로 쓴다(1 다음 2 는 12). 키패드가 닫혀 있으면 `N개가 와야 해요 · 찍을 때마다 1개씩 늘어요` / `상자째 받으면 숫자를 눌러 먼저 입력하세요`.
- 수량 바로 밑에 흰 버튼 하나 `(프린터 아이콘) 상품 라벨 N장 출력 F12`. N 은 그 상품의 받은 수. 누르면 화면 아래 가운데 검정 토스트 `라벨 N장을 프린터로 보냈어요` 가 2.5초 뜬다. 버튼 밑에 남는 안내 줄은 없다.
- 라벨 크기(1×3 / 3×5)는 입고 화면에서 고르지 않는다. 설정(아래 띠 설정 → 프린터와 기기 설정, `/settings`)에 한 줄을 더하고, 재고 조회의 라벨 출력 칸과 같은 기기 값(`SKU_LABEL_SIZE_KEY`)을 쓴다.
- 적치 위: 스캔 칸, `적치 · 입고기본존에 N종 M개` / `선반을 찍으세요`. 왼쪽 `선반에 올릴 상품 · 올린 수 / 올릴 수`, 줄마다 사진·추천 선반(파랑 굵게)·이름·`바코드 · 오늘 14:00 입고`·`0 / 30`. 버튼 `일부만 올리기` · `방금 올린 것 되돌리기`. 오른쪽 `지금 올릴 상품` 큰 사진, `이 선반에 올리세요`, 큰 선반 코드, `이름 · 30개`, `선반을 찍으면 30개가 올라가요` / `다른 선반을 찍으면 그 선반에 올려요`.

**시안에 없어 정한 것** (계획 리뷰 뒤 사용자에게 보고):
1. **발주 입고 키**: F9 방금 찍은 것 되돌리기, F10 입고 끝내기(두 번), F11 덜 왔어요, F12 상품 라벨 출력, Esc 나가기(세던 것은 기기에 남는다, 지금과 같다). ↑↓ 줄 고르기, 숫자는 지금 줄의 받은 수를 새로 쓴다(키패드와 같은 규칙).
2. **덜 왔어요(F11)** = 지금 줄의 모자란 사유를 고른다. 오른쪽 수량 자리에 큰 버튼 셋과 취소: `덜 왔어요`(1) · `파손`(2) · `나중에 와요`(3) · `취소`(Esc). 고른 줄은 줄 설명 끝에 `· 덜 왔어요` 처럼 붙는다. 받은 수가 올 수 이상인 줄에서는 꺼진다.
3. **입고 끝내기(F10)** = 두 번 누른다. 모든 줄이 맞으면 오른쪽 맨 아래 파란 `입고 끝내기`, 아니면 목록 아래 `받은 만큼만 입고 끝내기`. 첫 누름에 문장 자리 아래 안내 `한 번 더 누르면 받은 만큼 입고해요 · 모자란 N종은 덜 왔어요로 남겨요`. 사유를 안 고른 모자란 줄은 `not_arrived`, 많은 줄은 `extra`(입고기본존 적치 대기로 들어감)로 보낸다. `wrong_item` 은 이 화면에서 쓰지 않는다(다른 상품은 바코드가 달라 그 줄에 세어지지 않는다).
4. **끝낸 뒤**: 지금 완료 화면(확인·부족·초과 숫자, `다른 발주 검수`·`바로 적치하기`)을 그대로 쓴다.
5. **발주 줄 사진·바코드·평소 선반**: core 도착 예정 응답의 발주 줄에 `barcode: string | null`(대표 바코드부터 첫 하나), `imageFileIds: string[]`, `usualLocationCode: string | null` 을 더한다(더하기만). 옛 core 면 사진 자리 회색, 바코드 자리에 `skuCode`, 평소 선반은 뺀다.
6. **meta**: `입고 · {공급처 이름} · {국내|해외} 발주` (발주 번호는 응답에 사람이 읽는 번호가 없어 뺀다). 공급처가 없으면 `공급처 없음`.
7. **기기 초안**: 새 초안 키 `po-receive:{warehouseId}:{poId}` (옛 `po-inspect:` 와 모양이 달라 섞지 않는다). 멱등 키·본문은 확정 순간 초안의 `submitted` 에 넣는다(지금 PoInspectionScreen 과 같다). 결과를 모르면 작업 실행기(`operationRunner`)가 스스로 다시 확인하고 그동안 요청은 끝나지 않으므로, 화면은 `보내는 중` 으로 잠근다. 앱을 다시 켜면 초안의 `submitted` 로 같은 키·같은 본문을 다시 보낸다. 거절(`ApiError.outcome === 'rejected'`)이면 키를 버리고 세던 상태로 돌아간다. 화면에 수동 재전송 버튼은 두지 않는다.
8. **핸디는 이번에 바꾸지 않는다.** `PurchaseOrderReceiveRoute` 는 스테이션이면 새 `PoReceiveWork`, 핸디면 지금 `PoInspectionScreen layout="handheld"`. 적치도 핸디는 지금 `PutawayQueueScreen`.
9. **적치 흐름**: 목록은 입고기본존 적치 대기 줄(입고 줄 단위, `canPutaway` 만, 서버 순서). 지금 줄은 처음엔 첫 줄, 상품을 찍으면 그 상품의 첫 줄(같은 상품 줄이 여럿이면 위부터). 찍은 바코드는 먼저 선반으로 찾고, 선반이 아니면 상품으로 찾는다. 선반을 찍으면 지금 줄의 남은 수(또는 일부만 올리기로 정한 수)를 그 선반에 바로 올린다. 평소 선반이 아니어도 묻지 않는다. 그 상품에 이 창고 평소 선반이 없으면 찍은 선반을 평소 선반으로 기억한다(`rememberAsUsual: true`, 지금 화면의 기본값이 켜짐이다). 평소 선반 기억은 지금 화면처럼 그 줄의 `canRememberUsual` 이 참일 때만 `rememberAsUsual: true` 를 싣고, 기억했다는 안내는 응답 `usualShelfSet === true` 일 때만 보인다. 다 올린 줄은 목록에서 흐리게 `다 올림` 으로 남기고 지금 줄은 다음 줄로.
   - **선반 찾기**: 지금 `StationPutawayFlow` 의 검색은 첫 20개 안에서만 코드 일치를 찾는다. 새 화면은 정확히 같은 코드가 나오거나 검색 페이지가 끝날 때까지 본 뒤에만 상품으로 넘긴다. 선반 조회가 실패하면 상품으로 넘기지 않고 `선반을 찾지 못했어요 · 다시 찍어 주세요`.
   - **목록 범위**: 기간은 `all`, 서버 페이지(200행)를 `nextCursor` 가 없을 때까지 이어 읽는다(지금 `usePutawayPending` 이 다음 페이지를 주는 방식 그대로). 읽는 중이면 `불러오는 중`, 실패면 `목록을 불러오지 못했어요` 로 빈 목록과 가른다. 상단 N종·M개는 읽은 `canPutaway` 줄 기준.
10. **일부만 올리기(F8)** = 오른쪽에 숫자 키패드(발주 입고와 같은 부품)가 열리고, 고른 수가 다음 선반 찍기에 쓰인다. 문장은 `N개만 올려요 · 선반을 찍으세요`. Esc 는 일부만 올리기 취소.
11. **방금 올린 것 되돌리기(F9)** = 이번에 이 화면에서 올린 마지막 적치를 취소한다. 두 번 누른다(첫 누름 안내 `한 번 더 누르면 A-01-08 의 30개를 입고존으로 돌려요 · 선반에서 꺼내 입고존에 놓아 주세요`). core 적치 응답에 `workLogId` 를 더해 받는다. 응답에 없으면(옛 core) 버튼을 끈다.
12. **적치 탭의 다른 일**(선반 복귀, 반품 양품, 오늘 적치 목록, 잘못 입고 취소, 기간 필터, 로케이션 라벨): 새 화면의 목록 아래 버튼 `다른 적치 보기`(F12)가 지금 적치 화면(`PutawayQueueScreen`)을 연다. 경로는 `/putaway?all=1`. 이동 화면·재고 상세가 `skuId`·`originLocationId` 를 붙여 여는 링크도 지금 적치 화면으로 간다(새 화면은 search 가 비었을 때만).
15. **라벨 장수 상한**: 서버는 상품당 200장·요청당 500장까지 받는다(`packages/domain-types/inventory-label.ts`). 받은 수가 200 을 넘으면 버튼을 `상품 라벨 200장 출력` 으로 줄이고 그 아래 작은 회색 `한 번에 200장까지 뽑아요` 를 보인다(나눠 보내기는 하지 않는다 — 중간 실패 처리가 커진다). 만들지 못한 라벨은 서버 `skipped` 의 사유로 안내한다: 바코드 없음 `바코드가 없어 라벨을 만들지 못했어요`, 그 밖 `이 상품은 라벨을 만들지 못했어요`.
16. **같은 상품의 발주 줄은 하나다**(`purchase_order_lines` 의 키가 `(poId, skuId)`). 그래서 발주 입고는 skuId 하나가 줄 하나다.
13. **적치할 것이 없을 때**: 문장 `올릴 상품이 없어요`, 목록 자리 비움, `다른 적치 보기` 는 남김.
14. **입고 탭의 첫 화면(F3 → `/inbound/quick`)은 이번에 바꾸지 않는다.** 간편 입고·중국 선적 상자·입고 내역도 그대로.

## Global Constraints

- 워크트리 `.claude/worktrees/feat+warehouse-station-inbound`, 브랜치 `feat/warehouse-station-inbound`(통합 브랜치 `feat/warehouse-station-integration` 에서 땀). PR 은 통합 브랜치로.
- 검증: 앱은 `cd native/warehouse-app && npx tsc -b && PATH=~/.nvm/versions/node/v24.14.0/bin:$PATH npx vitest run <바뀐 스펙> --maxWorkers=2`, 마지막에 전체. core 는 `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/core npx jest --testPathPattern=<스펙> --runInBand --forceExit` 와 `node --max-old-space-size=8192 ../../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`(워크트리 루트에서).
- core 변경은 응답에 칸을 더하는 것만. 마이그·새 라우트 없음. 배포는 core 먼저.
- 기능키·명령 바코드는 화면 버튼과 같은 `run` 을 부른다(`useStationActions` + `useShowActions`, 계획 2b 의 ReturnWork 와 같은 방식). F1~F7 은 탭 키라 쓰지 않는다.
- 색: 지금 누를 것 파랑 `#1d4ed8`, 주황·노랑 강조 금지. «» 「」 『』 금지, 설명 주석·이슈 번호 금지, 논리 단위 사이와 return 앞 빈 줄.

## Review Focus

- 같은 상품이 여러 입고 회차로 적치 대기에 두 줄 이상일 때: 상품을 찍으면 위 줄부터 고르고, 다 올린 뒤 다음 줄로 넘어가는지.
- 입고 끝내기 결과를 모를 때(응답 없음·5xx) 화면이 잠긴 채 기다리고, 앱을 껐다 켜도 초안의 같은 키·같은 본문으로 보내 두 번 입고되지 않는지.
- 적치 중 다른 기기가 같은 줄을 먼저 올려 남은 수가 줄었을 때(서버는 400 으로 거절): 목록을 다시 읽고 남은 수로 고쳐 보이는지, 다음 적치는 새 키인지. 409 `OPERATION_IN_PROGRESS` 같은 결과 모름은 키를 버리지 않는다(판정은 HTTP 상태가 아니라 `ApiError.outcome`).
- 선반 바코드와 상품 바코드가 같은 문자열일 때(드묾): 선반으로 본다(선반 먼저 찾기).
- 키패드로 0 을 넣은 줄과 한 번도 안 찍은 줄: 둘 다 받은 수 0 으로 보내고 사유는 `not_arrived`.

---

### Task 1: core 응답에 칸 더하기 (발주 줄 사진·바코드·평소 선반, 적치 기록 id)

**Files:**
- Modify: `apps/core/src/modules/inventory/procurement/services/purchase-order-expected-arrival.reader.ts`, `apps/core/src/modules/inventory/stock-projection/dto/expected-arrivals.dto.ts`(발주 줄 DTO), 도착 예정 응답을 조립하는 곳(줄을 DTO 로 옮기는 매퍼)
- Modify: `apps/core/src/modules/inventory/inbound/kernel/inbound-receipt.kernel.ts`(`putaway` 가 넣은 work log 의 id 를 돌려줌), `apps/core/src/modules/inventory/inbound/services/inbound.service.ts`(`putawayFromOrigin` 응답에 `workLogId`), 적치 응답 DTO
- Test: `apps/core/src/modules/inventory/stock-projection/services/expected-arrivals.reader.integration.spec.ts`, `apps/core/src/modules/inventory/core/controllers/inbound-workflow-http.integration.spec.ts`
- Modify: `apps/core/src/modules/inventory/inbound/dto/putaway-pending.dto.ts` + `inbound-putaway.reader.ts`(적치 대기 줄에 `barcode: string | null`, `canRememberUsual: boolean`)
- Modify: `apps/core/src/modules/inventory/inbound/services/inbound.service.arrival-characterization.integration.spec.ts`(적치 응답 전체 비교에 `workLogId: expect.any(String)`)
- Modify: `native/warehouse-app/src/domains/inbound/types.ts`(`ExpectedArrivalLine` 에 `barcode?: string | null; imageFileIds?: string[]; usualLocationCode?: string | null`, 적치 대기 줄에 `barcode?: string | null; canRememberUsual?: boolean`), `src/domains/inbound/mutations.ts`(`usePutaway` 응답 타입에 `workLogId?: string`)

**Interfaces:**
- Produces: 발주 줄 `{ …지금 칸, barcode: string | null, imageFileIds: string[], usualLocationCode: string | null }`. 평소 선반은 `readUsualShelves(tx, skuIds, warehouseId)` 의 `usualLocationCode`, 사진은 `readSkuImageFileIds`, 바코드는 `sku_barcodes` 를 `isPrimary desc, barcode asc` 로 읽은 첫 값.
- Produces: `POST /inbound/putaway` 응답 `{ success: true, usualShelfSet: boolean, workLogId: string }`(컨트롤러에 응답 DTO 가 아직 없으니 `PutawayResponseDto` 를 만들어 `@ApiOkResponse` 로 단다). kernel `putaway` 반환은 `{ skuId, warehouseId, workLogId }`(work log INSERT 에 `returning`). 배포 전에 저장된 멱등 응답에는 `workLogId` 가 없으니 앱은 선택 칸으로 받는다.
- Produces: 적치 대기 줄 `barcode`(대표 바코드 첫 값), `canRememberUsual`(`readUsualShelves` 의 값).
- 발주 줄 조립은 `expected-arrivals.reader.ts` 가 `row.lines` 를 그대로 넘기므로 리더만 고치면 된다. 평소 선반은 발주의 `sourceWarehouseId` 기준.

- [ ] 실패하는 통합 테스트: `발주 줄이 대표 바코드·사진 id·이 창고 평소 선반 코드를 싣는다`(바코드 둘이면 대표 것, 사진·평소 선반 없으면 `[]`·`null`). `적치 응답이 적치 취소에 쓸 workLogId 를 싣고, 그 id 로 취소된다`. `적치 대기 줄이 대표 바코드와 평소 선반 기억 가능 여부를 싣는다`(다른 창고에 평소 선반이 있으면 `canRememberUsual: false`).
- [ ] 실행해 실패 확인.
- [ ] 구현. 멱등 재전송은 저장된 응답을 그대로 돌려주므로 따로 할 일 없음.
- [ ] 두 스펙 통과, core type-check 0.
- [ ] 커밋 `[core] 발주 도착 예정 줄에 사진·바코드·평소 선반을, 적치 응답에 작업 기록 id 를 싣는다`

### Task 2: 발주 입고 세기 모듈 `poTally`

**Files:**
- Create: `native/warehouse-app/src/domains/inbound/poTally.ts`, `poTally.test.ts`

**Interfaces:**
- Consumes: `ExpectedArrivalLine`(Task 1 칸 포함), `ShortReason`(`inspectionState.ts`).
- Produces:
  - `type PoTally = { counts: Readonly<Record<string, number>>; reasons: Readonly<Record<string, ShortReason>>; history: readonly string[]; current: string | null }` — 키는 발주 줄의 `skuId`(지금 검수 본문과 같은 키), `history` 는 찍어서 센 skuId 순서.
  - `emptyTally(): PoTally`
  - `scanSku(lines, t, skuId): { tally: PoTally; outcome: 'counted' | 'not-in-order' }` — 1 더하고 `current` 를 그 줄로.
  - `setCount(lines, t, skuId, total): PoTally` — 그 줄 받은 수를 `total`(0~9999)로 새로 쓰고 그 줄의 history 를 지운다.
  - `undoLast(t): PoTally` — history 마지막 하나를 빼고(0 아래로 안 감), `current` 를 그 줄로. history 가 비면 그대로.
  - `setReason(t, skuId, reason: ShortReason): PoTally`
  - `poRows(lines, t): Array<{ line; received: number; expected: number; state: 'open' | 'done' | 'over'; reason: ShortReason | null }>` — `expected` 는 `outstandingQty`.
  - `poTotals(lines, t): { received: number; expected: number; complete: boolean; shortKinds: number }`
  - `inspectionLines(lines, t): Array<{ skuId: string; countedQty: number; reason?: InspectionReason }>` — 모든 줄을 싣는다. 모자라면 고른 사유 또는 `not_arrived`, 많으면 `extra`, 같으면 사유 없음.

- [ ] 실패하는 테스트: 찍으면 1씩, `setCount` 뒤 `undoLast` 가 음수를 만들지 않음, 사유 기본값 `not_arrived`, 많으면 `extra`, 발주에 없는 상품 `not-in-order`, `poTotals.complete` 는 모든 줄이 받은 수 = 올 수일 때만.
- [ ] 실행해 실패 확인 → 구현 → 통과.
- [ ] 커밋 `[물류앱] 발주 입고를 한 개씩 세는 상태를 만든다`

### Task 3: 발주 입고 화면 `PoReceiveWork`

**Files:**
- Create: `native/warehouse-app/src/station/inbound/PoReceiveWork.tsx`, `PoReceiveWork.test.tsx`, `src/station/inbound/poReceiveActions.ts`, `src/station/ui/NumberKeypad.tsx`(발주 입고와 적치가 함께 씀), `NumberKeypad.test.tsx`
- Modify: `native/warehouse-app/src/app/routes/PurchaseOrderReceiveRoute.tsx`(스테이션 → `PoReceiveWork`), `src/station/commandSheet.ts`(새 키 표를 시트에), 관련 라우터 스펙
- Modify: `src/station/inbound/PoInspectionScreen.test.tsx` — 스테이션 배치 스펙은 새 화면 스펙으로 옮기고 핸디 스펙만 남긴다.

**Interfaces:**
- Consumes: Task 2 전부, `useExpectedArrivals`, `useSkuByBarcode`, `useInspectPurchaseOrder`, `useWorkDraft`, `WorkFrame`, `ItemPhoto`, `ScanField`, `useStationActions`, `useShowActions`, `useHumanKeys`, `useScanner`, `useDigitCommands`(숫자 명령 바코드 — 키패드·키보드 숫자와 같은 처리기), 지금 완료 화면(PoInspectionScreen 의 done 부분을 그대로 옮기거나 export 해서 씀).
- Produces: `export function PoReceiveWork(props: { poId: string }): JSX.Element`, `export function NumberKeypad(props: { onDigit(d: number): void; onClear(): void; onDone(): void }): JSX.Element`(버튼 이름은 숫자, `지우기`, `확인`), `PO_RECEIVE_ACTIONS`(undo F9 `방금 찍은 것 되돌리기`, finish F10 `입고 끝내기`, short F11 `덜 왔어요`, label F12 `상품 라벨 출력`, back Esc `나가기`).

- [ ] 실패하는 테스트(이름과 단언):
  - `찍을 때마다 1개씩 늘고 합계가 바뀐다` — 실크모 바코드 4번 → 그 줄 `4 / 10`, 머리 `7 / 23`(다른 줄 3/3 이 이미 맞는 픽스처).
  - `가운데 숫자를 누르면 키패드가 열리고 처음 누른 숫자가 새로 쓴다` — 숫자 버튼 클릭 → `1`,`2` → `12 / 10`, `확인` 으로 닫힘.
  - `방금 찍은 것 되돌리기는 마지막에 센 줄에서 하나 뺀다`.
  - `덜 왔어요로 사유를 고르면 줄에 붙고 본문에 실린다` — F11 → `2`(파손) → 줄 설명에 `· 파손`, 끝내기 본문 그 줄 `reason: 'damaged'`.
  - `입고 끝내기는 두 번 눌러야 보낸다` — 첫 F10 안내 문구, 두 번째에 POST 1회, 본문은 `inspectionLines` 와 같다.
  - `결과를 모르면 보내는 중으로 잠그고, 다시 열면 같은 키·같은 본문으로 보낸다` — 초안에 `submitted` 가 든 채 화면을 다시 열면 그 키·본문으로 POST.
  - `덜 왔어요 사유를 고르는 중에는 숫자가 받은 수를 바꾸지 않는다`.
  - `발주에 없는 상품을 찍으면 알리고 세지 않는다`.
  - 다 받은 줄은 흐리게 `다 받음`, 많으면 `N개 더 옴`.
- [ ] 실행해 실패 확인 → 구현 → 통과. 라벨 버튼은 Task 4 가 붙인다(이 태스크에선 자리 없음).
- [ ] 커밋 `[물류앱] 작업대 발주 입고: 찍을 때마다 1개씩 세고, 숫자 키패드로 고친다`

### Task 4: 상품 라벨 출력과 설정의 라벨 크기

**Files:**
- Modify: `native/warehouse-app/src/station/inbound/PoReceiveWork.tsx`(+ 스펙), `src/domains/labels/usePrintLabels.ts`(크기 읽기 `readSkuLabelSize(prefs)` 를 여기로 옮겨 export), `src/domains/labels/SkuLabelPrintPanel.tsx`(옮긴 함수 사용), `src/app/routes/SettingsRoute.tsx`(라벨 크기 한 줄) + `SettingsRoute.test.tsx`
- Create: `src/domains/labels/SkuLabelSizeSetting.tsx`

**Interfaces:**
- Consumes: `usePrintLabels`, `fetchSkuLabels(api, { size, items: [{ skuId, copies }] })`, `SKU_LABEL_SIZE_KEY`, `useSaveToast`(또는 같은 모양의 화면 아래 토스트).
- Produces: `export function readSkuLabelSize(prefs: DevicePrefs): SkuLabelSize`(지금 `SkuLabelPrintPanel.tsx` 의 `readSize` 를 옮겨 이름을 바꾼다), `export function SkuLabelSizeSetting(): JSX.Element`(`1×3`·`3×5` 두 버튼, `aria-pressed`, 고르면 `prefs.set`).

- [ ] 실패하는 테스트:
  - `상품 라벨 버튼은 받은 수만큼 장수를 보낸다` — 4개 센 뒤 F12 → `fetchSkuLabels` 본문 `copies: 4`, 크기는 기기 값, 토스트 `라벨 4장을 프린터로 보냈어요`.
  - `받은 수가 0 이면 라벨 버튼이 꺼진다`.
  - `받은 수가 201 이면 200장만 보내고 한 번에 200장까지 뽑아요 를 보인다`.
  - `프린터가 없으면 설정에서 고르라고 알린다` — 토스트 `라벨 프린터를 설정에서 골라 주세요`. 바코드가 없어 건너뛰면 `바코드가 없어 라벨을 만들지 못했어요`, 다른 사유로 건너뛰면 `이 상품은 라벨을 만들지 못했어요`, 프린터 오류면 `프린터로 보내지 못했어요`.
  - `설정에서 고른 라벨 크기를 재고 조회 라벨 출력도 쓴다`(SettingsRoute 스펙에서 고르고 prefs 값 확인).
- [ ] 실행해 실패 확인 → 구현 → 통과.
- [ ] 커밋 `[물류앱] 발주 입고에서 상품 라벨을 받은 수만큼 뽑고, 라벨 크기는 설정에서 고른다`

### Task 5: 적치 화면 `PutawayWork`

**Files:**
- Create: `native/warehouse-app/src/station/inbound/PutawayWork.tsx`, `PutawayWork.test.tsx`, `src/station/inbound/putawayActions.ts`
- Modify: `src/app/routes/PutawayRoute.tsx`(스테이션이고 search 가 비었으면 `PutawayWork`, `all`·`skuId`·`originLocationId` 중 하나라도 있거나 핸디면 지금 `PutawayQueueScreen`), `src/domains/inbound/putawaySearch.ts`(지금 검증에 `all?: 1` 추가), `src/station/commandSheet.ts`, 관련 라우터 스펙

**Interfaces:**
- Consumes: `usePutawayPending(warehouseId, …)`(입고기본존·`canPutaway`, 페이지 이어 읽기), `usePutaway`, `useCancelPutaway`, 선반 코드 찾기(지금 `StationPutawayFlow` 의 조회를 정확 일치가 나오거나 페이지가 끝날 때까지 이어 보도록 고쳐 함께 쓴다), `useSkuByBarcode`, `NumberKeypad`(Task 3), `WorkFrame`, `ItemPhoto`, `useDigitCommands`.
- Produces: `export function PutawayWork(): JSX.Element`, `PUTAWAY_ACTIONS`(part F8 `일부만 올리기`, undo F9 `방금 올린 것 되돌리기`, more F12 `다른 적치 보기`, cancel Esc `일부만 올리기 취소`).
- 쓰기 규칙: 적치 한 번마다 선반을 찍은 순간 새 멱등 키. 결과를 모르면 작업 실행기가 다시 확인하는 동안 `보내는 중` 으로 잠근다. 거절(`ApiError.outcome === 'rejected'`, 남은 수 초과는 400)이면 목록을 다시 읽고 안내만 바꾸며 다음 적치는 새 키.

- [ ] 실패하는 테스트:
  - `선반을 찍으면 지금 줄의 남은 수 전부를 그 선반에 바로 올린다` — 본문 `{ lineId, toLocationId, quantity: 30 }`, 확인 단계 없음, 줄 `30 / 30` 흐리게 `다 올림`, 지금 줄이 다음 줄로.
  - `평소 선반이 아닌 선반을 찍어도 묻지 않고 올린다`.
  - `상품을 찍으면 그 상품 줄이 지금 줄이 된다`.
  - `일부만 올리기로 10 을 고르면 다음 선반에 10개만 올리고 남은 20 이 지금 줄로 남는다`.
  - `방금 올린 것 되돌리기는 두 번 눌러 마지막 적치를 취소한다` — 취소 본문 `{ workLogId }`, 줄이 `0 / 30` 으로 돌아옴. 응답에 `workLogId` 가 없으면 버튼이 꺼짐.
  - `평소 선반을 기억할 수 있는 줄만 찍은 선반을 기억한다` — `canRememberUsual: true` 면 본문 `rememberAsUsual: true`, false 면 싣지 않음. 안내는 `usualShelfSet: true` 일 때만.
  - `남은 수 초과로 거절되면 목록을 다시 읽고 다음 적치는 새 키다`(400 rejected).
  - `선반 검색 첫 페이지에 같은 코드가 없으면 다음 페이지까지 보고 선반으로 올린다`, `선반 조회가 실패하면 상품으로 넘기지 않는다`.
  - `목록이 여러 페이지면 이어 읽고, 불러오지 못하면 빈 목록과 다른 안내를 보인다`.
  - `이동 화면의 skuId 링크는 지금 적치 화면을 연다`(라우터 스펙).
  - `다른 적치 보기는 지금 적치 화면을 연다` — `/putaway?all=1`.
  - `올릴 상품이 없으면 올릴 상품이 없어요`.
- [ ] 실행해 실패 확인 → 구현 → 통과.
- [ ] 커밋 `[물류앱] 작업대 적치: 선반을 찍으면 바로 올라가고, 방금 올린 것을 되돌린다`

### Task 6: 정리와 전체 확인

- [ ] 스테이션에서 더는 안 쓰는 것 지우기: `PoInspectionScreen` 의 스테이션 배치 갈래(핸디 갈래는 남김), `PutawayQueueScreen` 의 스테이션 전용 분기 중 `PutawayWork` 가 대신하게 된 것(지금 적치 화면 자체는 `all=1` 로 남으므로 지우지 않는다). 쓰는 곳이 없어진 함수·키만.
- [ ] `npx tsc -b`, 앱 전체 vitest(Node 24), core type-check.
- [ ] 커밋 `[물류앱] 발주 입고·적치 옛 스테이션 갈래를 정리한다`
- [ ] 브랜치 전체 리뷰(Codex) → 지적 반영 → PR 을 통합 브랜치로. #1882 는 2d 가 남아 열어 둔다.
