# 물류앱 반품 검수 화면 개편 (계획 2b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 스테이션 반품의 두 화면(소포 세기 → 검수)을 시안의 한 화면으로 합친다. 상품을 찍으면 양품으로 세고, 방금 찍은 상품만 불량이나 보류로 바꾸며, 다 찍으면 검수 끝내기 한 번으로 도착과 검수를 함께 보낸다.

**Architecture:** 화면 상태는 새 순수 모듈 `domains/customer-returns/tally.ts` 가 들고(찍은 수·불량·보류·찍은 순서), 화면 `station/returns/ReturnWork.tsx` 는 계획 2a 의 `WorkFrame`·`ScreenActions` 틀에 그 값을 그린다. 서버 호출은 지금 쓰는 두 API(도착 `recordArrival` → 검수 `recordInspection`)를 그대로 잇고, 결과를 모르는 쓰기·거절 처리도 지금 규칙을 옮긴다. 상품 사진은 core 반품 수신 상세에 `imageFileIds` 를 더해 받는다.

**Tech Stack:** Tauri 2 + React 19, TanStack Query, Tailwind v4, vitest + Testing Library. core 는 NestJS + Drizzle, jest.

**Spec:** 채팅에서 확정한 캔버스 시안(저장소에 링크 없음) — 반품 보드 네 장(목록, 찍는 중, 다 찍은 뒤, 불량으로 바꾸기를 누른 뒤). 아래 1~8 은 시안에 없던 것을 채팅에서 사용자와 함께 확정했다. 확정 사항:
- 위: 큰 스캔 칸, 옆에 `반품 · 변심** 님이 보낸 상자 · 방금 도착 처리했어요` 한 줄과 큰 문장(`상품을 찍으세요` / `모두 찍었어요` / `불량인지 보류인지 고르세요`).
- 왼쪽: `이 반품에 든 상품 · 찍은 수 / 돌아올 수`, 머리에 반품 전체 `1 / 3` 큰 숫자. 줄마다 사진, 상품명, `바코드 · 사유 · 양품 N · 불량 N`(보류가 있으면 `· 보류 N`), 오른쪽 `찍은 수 / 돌아올 수`. 방금 찍은 줄은 굵은 테두리.
- 목록 아래 버튼: `덜 왔어요` · `방금 찍은 것 되돌리기` · `이 반품 나중에 하기`.
- 오른쪽: `방금 찍은 상품` 큰 사진·이름, 상태 한 줄(`양품으로 셌어요` 파랑 / `불량으로 바꿨어요` / `보류로 바꿨어요`), 그 아래 버튼(양품이면 `불량으로 바꾸기`, 불량·보류면 `양품으로 되돌리기`). 다 찍으면 맨 아래 파란 `검수 끝내기` 와 한 줄 안내(보류 없으면 `누르면 환불 요청까지 진행돼요`, 교환이면 교환품 출고, 보류가 있으면 `보류가 있어 환불은 CS 가 정해요`).
- `불량으로 바꾸기` 를 누르면 그 버튼 자리에 큰 버튼 둘과 취소: `불량`(팔 수 없어요. 환불은 그대로 진행돼요) · `보류 · CS 확인`(판단이 어려울 때. 환불은 CS 가 정해요) · `취소`.

**시안에 없어 정한 것** (사용자 확인 완료):
1. **덜 왔어요** = 지금까지 찍은 수만 도착으로 보내고 목록으로(`남은 물건은 CS 가 정해요`). 서버는 덜 온 반품을 CS 가 미도착으로 닫기 전에는 검수를 받지 않으므로(`customer-return-receiving.manager.ts` 의 부분 도착 거절), 이때 고른 불량·보류는 보내지 않는다. 불량·보류를 고른 뒤 누르면 두 번 눌러야 하고 첫 누름에 `불량·보류 표시는 남은 물건이 정해진 뒤 다시 골라요` 를 보인다.
2. **이미 도착한 반품을 다시 열 때**(전에 덜 왔어요로 보냈거나 옛 화면에서 도착만 확정한 반품): 이미 도착한 수는 찍은 수에 양품으로 채워 연다. 남은 것이 있으면 이어 찍고, 다 왔거나 CS 가 미도착으로 닫았으면 바로 `모두 찍었어요` 상태다. 찍으면 새로 온 것으로 센다(남은 수가 있는 항목만). 이미 도착한 것은 바코드로 새 물건과 가릴 수 없으므로, 그 줄을 ↑↓ 나 눌러서 고른 뒤 F8 로 불량·보류를 고른다. 남은 수가 없는 상품(다 왔거나 미도착으로 닫힘)을 찍으면 수를 늘리지 않고 그 상품을 고른다. 목록에서 찍어 연 첫 스캔도 같은 규칙(검수만 남은 반품이면 고르기만).
3. **이 반품 나중에 하기** = 아무것도 보내지 않고 목록으로. 이번에 찍은 것이 있으면 두 번 눌러야 버린다(지금 Esc 와 같다).
4. **검수 끝내기** = 두 번 누른다. 첫 누름에 오른쪽 안내가 `한 번 더 누르면 환불을 요청해요`(보류가 있으면 `CS 확인으로 넘겨요`, 교환이면 교환품 출고)로 바뀐다. 이번에 찍은 것이 있으면 도착을 먼저 보내고 이어서 검수를 보낸다.
5. **키**: F10 검수 끝내기, F11 덜 왔어요, F8 불량·보류로 바꾸기(고르기 중에는 1 불량, 2 보류), F9 방금 찍은 것 되돌리기, Esc 나중에 하기(고르기 중에는 취소). 바코드가 안 찍히는 상품은 지금처럼 ↑↓ 로 줄을 고르고 숫자로 그 줄의 찍은 수를 친다.
6. **사진**: core 반품 수신 상세 항목에 `imageFileIds` 를 더한다(더하기만, 마이그 없음). core 를 먼저 배포한다. 옛 core 면 사진 자리에 회색 상자. **고객 이름**(`변심** 님`)은 상세 응답에 넣지 않는다(개인정보 응답 선언이 늘어난다). 목록 줄의 `customerMasked` 를 열 때 함께 넘겨 `ReturnsScreen` 이 그 반품 id 에 붙여 들고 있고, 모르면(다시 읽기만 한 경우 등) meta 에서 이름을 뺀다.
7. **반품 목록 화면(`ReturnList`)도 시안(반품 목록 보드)대로 바꾼다.** 위는 스캔 칸과 `반품 · 받을 반품 N건`·`반품 상자의 상품을 찍으세요`, 아래는 목록 하나. 줄마다 `고객 님 · 상품 요약` 과 오른쪽 상태 한 마디(`ready` 검수만 남았어요 / `partial` 덜 왔어요 / `awaiting` 아직 안 왔어요), 검수 대기를 먼저. 고른 줄은 굵은 테두리. 대기 카드 셋(도착 대기·검수 대기·선반 복귀 대기)과 표 머리, 주문번호·수량 칸은 뺀다. 지금 동작(상품을 찍어 열기, 숫자를 치면 검색칸이 열리고 Enter 로 주문번호 검색 뒤 0건이면 상품 바코드로 다시 찾기, F9 검색, Esc 검색 지우기, ↑↓·Enter 열기)은 그대로 두고, 검색칸은 위 스캔 칸 자리에 연다. 목록이 잘렸으면(서버 `total` > 받은 줄) 목록 끝에 `외 N건은 찍거나 검색하세요` 한 줄만 남긴다(시안에는 없음, 잘린 줄을 모른 채 지나치지 않게).
8. **핸디 화면은 이번에 바꾸지 않는다.** 모바일 카메라 화면은 계획 3(#1883).

## Global Constraints

- 브랜치: PR #1887(계획 2a)이 통합 브랜치 `feat/warehouse-station-integration` 에 머지된 뒤, 그 브랜치에서 `feat/warehouse-station-returns` 를 새로 딴다. PR 은 통합 브랜치로.
- 검증: 앱은 `cd native/warehouse-app && npx tsc -b && npx vitest run <바뀐 스펙> --maxWorkers=2`, 전체는 Node 24. core 는 `npx jest <바뀐 스펙> --maxWorkers=2` 와 `npm run type-check`.
- 서버 쓰기 규칙: 도착은 화면을 열 때 만든 멱등 키 하나. 보내기는 단계로 나눈다 — `idle` → (`arrivalPending`) → 도착 응답을 받으면 그 응답 뷰로 바꾸고 이번에 찍은 수(`counts`)를 비운다(불량·보류는 남김, 두 번 더해지지 않게) → (`inspectionPending`) → 끝. 결과를 모르는 쓰기(응답 없음·5xx)는 입력을 잠그고, 그 단계의 같은 본문을 F10(덜 왔어요면 F11)이 다시 보낸다. 검수 결과를 모르면 상세를 다시 읽지 않고 그 검수 본문을 잠근 채 다시 보낸다(서버는 같은 결과면 그대로 돌려준다). 덜 왔어요의 재시도는 도착만 보낸다. 거절(4xx)은 상세를 다시 읽어 그 단계로 열고, 다시 읽기도 실패하면 잠근 채 안내만 바꾼다(옛 counts 를 고쳐 같은 키·다른 본문이 되지 않게).
- 미도착으로 닫힌 반품(`csResolution.missing`)은 스캔·숫자·Backspace·숫자 명령 바코드 어느 길로도 새 도착을 만들지 않는다.
- 기능키·명령 바코드 동작은 화면 버튼과 같은 `run` 을 부른다.
- 색: 지금 누를 것 파랑 `#1d4ed8`, 주황·노랑 강조 금지. «» 「」 『』 금지, 설명 주석·이슈 번호 금지, 논리 단위 사이와 return 앞 빈 줄.

## Review Focus

- 한 반품에 같은 바코드의 항목이 둘 이상일 때(옵션이 다른 같은 SKU): 찍은 수가 남은 항목부터 채워지는지, 되돌리기가 마지막으로 센 항목을 빼는지.
- 도착은 됐는데 검수가 실패한 경우(도착 응답 뒤 검수 4xx·5xx): 다시 열면 이미 도착한 수가 양품으로 채워져 있어 검수만 다시 하면 되는지. 같은 소포를 두 번 도착으로 보내지 않는지.
- 고르기(불량·보류) 중에 스캔이 오면: 고르기를 닫고 새 상품을 세는지, 고르기 결과가 엉뚱한 상품에 붙지 않는지.
- 되돌리기·숫자 입력 뒤 한 항목의 찍은 수 < 불량 + 보류가 되지 않는지. 첫 개 불량 → 둘째 양품과 그 반대 순서에서 되돌리기 결과.
- 도착 성공 → 검수 실패 → 다시 읽기 실패, 검수 503(반영 안 됨·반영됨 둘 다), 이미 held·settled 인 같은 결과 재전송.
- 덜 왔어요 뒤 목록 안내, 미도착으로 닫힌 반품(`csResolution.missing`)의 다 찍음 판정.

---

### Task 1: core 반품 수신 상세에 상품 사진 id

**Files:** `apps/core/src/modules/sales-order/customer-return/customer-return.reader.ts`(항목 타입·`itemsOf`·뷰 매핑), 그 리더 스펙(없으면 `customer-return.reader.spec.ts` 에 순수 매핑만), `native/warehouse-app/src/domains/customer-returns/types.ts`, `fixtures.ts`.

- [ ] 실패 테스트: 반품 수신 상세 항목에 SKU 사진 id 가 실린다. 사진 없는 SKU 는 빈 배열.
- [ ] `itemsOf` 에서 `readSkuImageFileIds(trx, skuIds)`(`inventory/sku-catalog/services/sku-image-files.ts`, 같은 `DbTx`)로 읽어 항목마다 `imageFileIds: map.get(skuId) ?? []`. 뷰 항목 타입과 매핑(현재 `shelfCode` 옆)에 `imageFileIds: string[]`.
- [ ] 앱 `ReturnItem` 에 `imageFileIds?: string[]`(옛 core 는 안 싣는다), `fixtures.item` 기본값은 두지 않음.
- [ ] 커밋: `[core·물류앱] 반품 수신 상세에 상품 사진 id 를 싣는다`

### Task 2: 한 화면 초안 모델 `tally.ts`

**Files:** 새 `native/warehouse-app/src/domains/customer-returns/tally.ts` · 테스트 `tally.test.ts`. 기존 `parcel.ts`(`scanIntoParcel`·`setParcelCount`·`arrivalItems`)와 `inspection.ts`(`inspectionItems`) 규칙을 재사용하거나 옮긴다.

- [ ] 상태: `{ counts: ParcelCounts /* 이번에 새로 센 수 */, marks: Map<itemId, { rejected; held }>, history: Array<{ kind: 'scan'; itemId } | { kind: 'mark'; itemId; to: 'rejected' | 'held' | 'good'; from: 'rejected' | 'held' | 'good' }>, current: string | null }`. 한 항목의 찍은 수 = `arrivedQty + counts`, 양품 = 찍은 수 − 불량 − 보류. 모든 함수는 `view` 를 받는다(이미 도착 수가 필요하다).
- [ ] `startTally(view, firstScan?)`: 빈 상태에 첫 스캔을 `scanTally` 규칙으로 적용.
- [ ] `scanTally(view, t, code)`: 미도착으로 닫히지 않았고 남은 수가 있는 항목이 있으면 +1 → `counted`(history 에 scan, current 그 항목). 남은 수가 없는 이 반품의 상품이면 `selected`(수 그대로, current 만). 없는 상품 `unknown`.
- [ ] `selectItem(t, itemId)`: ↑↓·줄 누르기로 current 를 바꾼다(이미 도착한 것을 고칠 때).
- [ ] `markCurrent(view, t, to)`: current 항목의 한 개를 `good`→`rejected`/`held`, 또는 `rejected`/`held`→`good`. 옮길 개수가 없으면 `none`. history 에 mark.
- [ ] `undoLast(view, t)`: history 의 마지막 기록을 되돌린다. scan 이면 그 항목 counts −1, 그 뒤 찍은 수 < 불량 + 보류가 되면 그 항목의 마지막 mark 부터 거꾸로 풀어 맞춘다. mark 면 그 표시를 되돌린다. 기록이 없으면 `none`.
- [ ] `setTypedCount(view, t, itemId, total)`: 숫자로 친 값은 줄에 보이는 찍은 수 누계다. 새로 센 수 = total − 이미 도착. 하한 `max(이미 도착, 불량 + 보류)`, 상한 기대(미도착으로 닫혔으면 이미 도착, 즉 새로 셀 수 없음). 친 뒤 그 항목의 scan 기록은 history 에서 지운다(되돌리기가 손 입력을 건너뛰지 않고 엉뚱하게 빼지 않게).
- [ ] `tallyRows(view, t)`·`tallyTotals(view, t)`·`isComplete(view, t)`(모든 항목 찍은 수 = 기대, 미도착으로 닫혔으면 = 이미 도착이라 늘 참)·`arrivalBody(t)`·`inspectionBody(view, t)`(모든 항목 한 번씩, 합 = 찍은 수).
- [ ] `afterArrival(t)`: 도착 응답을 받은 뒤 counts 와 scan 기록을 비운다(불량·보류와 current 는 남김). 응답 뷰의 이미 도착에 이미 들어갔으므로 두 번 더하지 않는다.
- [ ] 테스트: 같은 바코드 두 항목, 첫 개 불량 → 둘째 양품과 반대 순서의 되돌리기, 손 입력 뒤 되돌리기, 숫자 하한·상한, 미도착 닫힘에서 스캔·숫자 모두 새로 세지 않음, 이미 도착 채움, afterArrival 뒤 inspectionBody 합. 커밋: `[물류앱] 반품 한 화면의 찍은 수·불량·보류 계산`

### Task 3: 반품 한 화면 `ReturnWork` — 화면과 입력

**Files:** 새 `src/station/returns/ReturnWork.tsx`(+ 필요하면 `ReturnSide.tsx`), `returnsActions.ts`, `src/station/commandSheet.ts`·`commandSheet.test.ts`, `ReturnsScreen.tsx`·`returnsTypes.ts`, `ReturnList.tsx`(열 때 `customerMasked` 를 넘김), 삭제 `ParcelWork.tsx`·`InspectReturn.tsx` · 테스트: 새 `ReturnWork.test.tsx`, `ReturnList.test.tsx`(옛 소포 세기 영역을 기다리는 단언), `__fixtures__/renderReturns.tsx`, `returnsServer.ts`.

- [ ] 실패 테스트부터(화면): 찍으면 줄의 `1 / 2` 와 머리 `1 / 3`, 오른쪽 `방금 찍은 상품` 이름과 `양품으로 셌어요`. 줄 설명 `양품 1 · 불량 0`, 보류가 있으면 `· 보류 1`. 다 찍으면 문장 `모두 찍었어요` 와 `검수 끝내기` 버튼.
- [ ] `WorkFrame` 배치: meta `반품 · 변심** 님이 보낸 상자`(이름을 모르면 `반품`), sentence, list(`<ol aria-label="이 반품에 든 상품">`, 줄마다 `ItemPhoto`(계획 2a `CurrentItem.tsx`), 현재 줄 `aria-current`, 줄을 누르면 `selectItem`), side(방금 찍은 상품·고르기·검수 끝내기), actions(`ScreenActions` 로 덜 왔어요 F11 · 방금 찍은 것 되돌리기 F9 · 이 반품 나중에 하기 Esc). 사유·메모 띠(`ReturnReasonBand`)는 meta 아래에 그대로.
- [ ] 고르기: F8 또는 `불량으로 바꾸기` → 문장 `불량인지 보류인지 고르세요`, 오른쪽 버튼 셋. 1·`불량`, 2·`보류 · CS 확인`, Esc·`취소`. 고르기 중 스캔은 고르기를 닫고 새로 센다(고르기 결과가 새 상품에 붙지 않는다).
- [ ] `returnsActions.ts`: `confirmArrival`·`inspectAfterArrival`·`confirmInspection` 을 `finish`(F10 검수 끝내기)·`short`(F11 덜 왔어요)·`mark`(F8 불량·보류로 바꾸기)·`undo`(F9 방금 찍은 것 되돌리기)·`back`(Esc 이 반품 나중에 하기)으로 바꾼다. 목록의 `search`(F9)·`clear` 는 그대로. 명령 바코드 시트(`commandSheet.ts`)의 반품 칸을 새 키로 바꾸고, F9 는 `검색 · 방금 찍은 것 되돌리기` 로 적는다. 시트 스펙도 같이.
- [ ] `ReturnsScreen`: `receive`·`inspect` 단계 모두 `ReturnWork` 로, 두 단계 모두 `firstScan` 을 넘긴다(`returnsTypes.ts` 의 inspect 에도 필드). 목록에서 연 반품의 `customerMasked` 를 id 와 함께 들고 다시 열 때도 쓴다. `onArrived` 분기는 없앤다.
- [ ] 이 태스크에서 깨지는 `ReturnList.test.tsx`(소포 세기 영역 단언)와 픽스처 문장은 여기서 고친다.
- [ ] 옮길 옛 스펙 묶음(입력 쪽): 반품 사유와 메모, 스캔(없는 상품·더 받을 수 없음), 손 입력, Esc, 목록에서 찍어 연 첫 스캔(검수만 남은 반품이면 고르기만), 이미 받은 소포가 있는 반품(→ 이미 도착 채움, 찍으면 새로 셈, 줄을 골라 불량).
- [ ] 보내기(F10·F11)는 Task 4 가 잇는다. 이 태스크 끝에는 화면·입력 스펙이 초록이면 된다. 옛 두 화면의 보내기 스펙은 Task 4 에서 옮기므로, 이 태스크에서 두 화면을 지울 때 그 스펙 묶음은 Task 4 로 옮길 목록으로 남겨 둔다(`it.todo` 로 이름만).
- [ ] 커밋: `[물류앱] 반품 소포 세기와 검수를 한 화면으로 합친다`

### Task 4: 반품 한 화면 — 보내기

**Files:** `ReturnWork.tsx`, `ReturnWork.test.tsx`, `returnsServer.ts`.

- [ ] 단계 상태 `idle | arrivalPending | inspectionPending` 과 잠금. 검수 끝내기 두 번째 누름 → 새로 센 수가 있으면 `recordArrival`(멱등 키는 마운트 때 한 번) → 응답 뷰로 바꾸고 `afterArrival` → `recordInspection(inspectionBody)`. 성공하면 목록으로 `주문번호 검수까지 끝냈어요 — 환불을 요청했어요. 양품 N개는 F4 적치에서 선반에 넣어 주세요.`(보류가 있으면 `CS 확인으로 넘겼어요`, 교환이면 교환품 출고).
- [ ] 결과를 모르는 쓰기: 도착이면 `arrivalPending` 으로 잠그고 F10 이 같은 도착 본문 → 이어서 검수. 검수면 `inspectionPending` 으로 그 검수 본문을 잠근 채 F10 이 다시 보낸다(상세를 다시 읽지 않는다, 불량·보류가 사라지지 않게). 덜 왔어요면 F11 이 도착만 다시.
- [ ] 거절(4xx): 상세를 다시 읽어 그 단계로 연다(`open`). 다시 읽기도 실패하면 입력을 잠근 채 안내만 바꾼다.
- [ ] 덜 왔어요: 새로 센 수가 0 이면 꺼짐. 불량·보류가 있거나 이미 도착이 있으면 두 번 누름(첫 누름 안내 `불량·보류 표시는 남은 물건이 정해진 뒤 다시 골라요`). 보내면 목록 `남은 물건은 CS 가 정해요`.
- [ ] 테스트(옛 스펙에서 옮김 + 새로): 결과를 모르는 도착 재전송, 서버 거절(N10), 도착 성공 → 검수 4xx → 다시 읽기 실패, 검수 503 반영 안 됨 → 같은 본문 재전송, 반영됨 → 같은 결과 재전송(서버가 그대로 돌려줌), 이미 held 인 같은 결과, 덜 왔어요 재시도는 도착만, 같은 소포가 두 번 도착으로 가지 않음(도착 요청 횟수 단언).
- [ ] 커밋: `[물류앱] 반품 한 화면의 도착·검수 보내기와 재시도`

### Task 5: 반품 목록 화면

**Files:** `src/station/returns/ReturnList.tsx`, `src/station/ui/WorkFrame.tsx`(side 가 없으면 한 열) · 테스트 `ReturnList.test.tsx`, `__fixtures__/renderReturns.tsx`(`listed()` 가 기다리는 줄 역할), `WorkFrame` 스펙.

- [ ] 실패 테스트: 목록 줄이 `변심** 님 · 루가래쉬 실크모 외 1` 과 상태 `검수만 남았어요`/`덜 왔어요`/`아직 안 왔어요` 로 그려지고 검수 대기가 먼저 온다. 대기 카드(`도착 대기`·`검수 대기`·`선반 복귀 대기` region)는 없다. 잘린 목록이면 `외 2건은 찍거나 검색하세요`. `WorkFrame` 에 side 가 없으면 오른쪽 열을 만들지 않는다.
- [ ] `WorkFrame` 으로: scan 은 검색칸이 닫혀 있으면 `ScanField`(계획 2a `outbound/panels.tsx`), 열려 있으면 그 자리에 지금 검색 입력(`aria-label="반품 검색"`). meta `반품 · 받을 반품 N건`, sentence `반품 상자의 상품을 찍으세요`, list `<ol aria-label="받을 반품">`(줄은 `button`, 고른 줄 `aria-current`), side·actions 없음. 검색(F9)·지우기(Esc)는 기능키 바에 남는다.
- [ ] `StatCard`·`useReturnGoods` 사용·표 머리·주문번호·수량 칸 삭제. 찍어 열기·검색·↑↓·Enter 스펙은 그대로 통과해야 한다(문장·역할 이름이 바뀐 단언과 `listed()` 만 고친다).
- [ ] 커밋: `[물류앱] 반품 목록을 한 줄 목록으로 줄인다`

### Task 6: 정리와 전체 확인

**Files:** `app/router.test.tsx` 등 반품 문장을 기다리는 스펙, `parcel.ts`·`inspection.ts`.

- [ ] 남은 옛 문장 찾기(`grep -rn "소포 세기\|검수 확정\|도착 확정" src`)와 고치기.
- [ ] 쓰지 않게 된 것 삭제: `parcel.ts`·`inspection.ts` 의 함수 중 `tally.ts` 가 안 쓰는 것, `RETURNS_ACTIONS` 옛 키, 옛 키 힌트.
- [ ] `npx tsc -b`, Node 24 로 `npx vitest run --maxWorkers=2` 전체, core `npm run type-check`.
- [ ] 커밋: `[물류앱] 반품 화면 옛 코드와 문구를 정리한다`

### 마무리

- [ ] 브랜치 전체 리뷰(Codex) → 지적 반영 → PR 을 통합 브랜치로. #1882 는 2c·2d 가 남아 열어 둔다.
- [ ] 배포 순서 메모: core(사진 id) 먼저, 물류앱 나중. 옛 core 에서도 화면은 회색 사진으로 동작한다.
