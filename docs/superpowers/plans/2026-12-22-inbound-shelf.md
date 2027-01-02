# 상품 입고 창에서 선반까지 넣기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. 태스크마다 구현 → Codex 리뷰(읽기 전용) → 반영 → 커밋.

**Goal:** 개별입고·바코드입고·인쇄대기 창 입고가 같은 규칙으로 선반까지 한 번에 넣는다. 정해진 선반이 없는 상품은 선반을 비워 두고 입고존에 남길 수 있다. 물류앱과 관리자 웹이 같은 규칙을 쓴다. 남긴 물건은 물류앱 `3. 적치` 화면에서 넣는다.

**Architecture:** core 의 `POST /inbound/simple` 품목마다 `locationId` 를 받아 그 선반에 바로 RECEIVE 한다(입고존을 거치지 않으므로 적치 대기가 생기지 않는다). 재고 현황 응답에 정해진 선반을 따로 내려주고, 선반 한 칸을 만드는 API 를 하나 둔다. 화면은 위치 칸을 콤보박스로 바꾼다.

**Tech Stack:** NestJS + Drizzle(core), React + TanStack Query + vitest(물류앱), Next.js + jest(관리자 웹)

**Spec:** 이 문서의 정한 것 절이 사용자와 시안으로 합의한 내용이다.

## 정한 것 (Spec)

1. 위치 칸을 누르면 정해진 선반(`정해진 선반`)이 맨 위, 그 아래 이 옵션의 재고가 지금 있는 다른 선반(`지금 12개 있음`)이 나온다. 다른 상품이나 최근 선반은 보여 주지 않는다.
2. 목록 아래 안내: 후보가 있으면 `다른 선반은 번호를 적거나 찍어 주세요`, 없으면 `선반 번호를 적거나 찍어 주세요`.
3. 글자를 적으면 등록된 선반을 부분일치로 최대 7개 보여 준다. 하이픈 없이 적어도 된다(`z0211` = `Z-02-11`, `z-1-2` = `Z-01-02`).
4. 스캐너로 찍거나 끝까지 적고 Enter 를 누르면 정확히 맞는 선반이 골라지고 그 줄의 입고수량 칸으로 간다. ↑↓ 로 고르고 Enter, Esc 로 닫는다(창은 닫히지 않는다).
5. 없는 번호를 끝까지 적으면 관리자에게만 `Z-02-11 새로 만들기` 가 나온다. **Enter 만으로는 만들어지지 않는다** — 누르거나 ↓ 로 고른 뒤 Enter 여야 한다.
   - 랙이 있으면 안내 없음.
   - 랙이 없으면(열은 있음) 같은 단추 + `Z-01은 처음 쓰는 랙이에요. 번호가 맞는지 확인해 주세요`. 랙까지 함께 만든다.
   - 열이 없으면 만들지 않는다: `Q열이 없어요. 번호를 다시 확인해 주세요`.
   - 끝까지 적지 않은 없는 번호: `없는 선반이에요. A-01-02처럼 끝까지 적으면 새로 만들 수 있어요`.
6. 만들 권한(`inventory.master.write`)이 없으면 `없는 선반이에요. 관리자에게 요청해 주세요`.
7. 위치 칸의 빈 자리 글씨는 `나중에 정하기`. 칸 밑 작은 글씨: 정해진 선반 그대로면 `정해진 선반`, 다른 선반이면 `원래 선반 Z-02-09`, 정해진 선반이 있는데 비웠으면 `선반을 적어 주세요`, 정해진 선반이 없고 골랐으면 `이 상품의 선반으로 기억해요`(서버가 기억할 수 있는 상품일 때만, `canRememberUsual`), 정해진 선반이 없고 비었으면 `정해진 선반이 없어요. 비워 두면 적치에 남아요`, 방금 만든 선반이면 `새로 만든 선반`.
8. 정해진 선반이 이미 있으면 다른 선반에 넣어도 바뀌지 않는다. 없던 상품만 처음 넣은 선반을 기억한다.
9. 정해진 선반이 있는 상품은 선반이 필수다(비우면 11번 문구로 막는다). 정해진 선반이 없는 상품은 비워 둘 수 있고, 비우면 입고존에 들어가 적치 대기로 남는다. 고르면 그 선반에 넣고 기억한다. 개별입고·바코드입고·인쇄대기 입고가 모두 같다. 막는 것은 화면이고, 서버는 선반 없는 입고를 지금처럼 입고존에 받는다.
10. 성공 알림은 지금 쓰는 알림(토스트) 그대로, 동작했을 때만 잠깐 뜬다.
    - 한 옵션 `STEP 1 연화제 10개 → Z-02-09`, 여러 옵션 `STEP 1 연화제 외 1건 입고`.
    - 선반 없이 한 옵션 `<상품> 5개 입고 · 아직 선반에 안 넣었어요`, 여러 옵션 가운데 남은 것이 있으면 `… 외 1건 입고 · 1건은 아직 선반에 안 넣었어요`.
    - 물류앱은 입고존에 남긴 입고(개별·바코드·인쇄대기)의 알림에 `지금 선반에 넣기` 단추를 붙이고 8초 띄운다. 단추에 포커스를 옮기지 않는다(스캐너 Enter 로 눌리면 안 된다). 누르면 적치 화면이 그 상품을 고른 채 열린다. 나머지 알림 시간은 그대로.
    - 관리자 웹은 적치 화면이 없으므로 단추 없이 `<상품> 5개 입고 · 선반은 물류앱 적치에서 넣어요`.
11. 입력 오류는 표 위 빨간 글 대신 경고 알림 + 해당 칸 빨간 테두리 + 그 칸으로 포커스. 테두리는 고칠 때까지 남는다.
    - `입고수량을 넣어 주세요`(모든 수량 칸), `<옵션>을 넣을 선반을 골라 주세요`, `없는 위치예요 <코드> · 위치 칸에서 고르거나 새로 만들어 주세요` / 권한이 없으면 `없는 위치예요 <코드> · 관리자에게 요청해 주세요`(그 옵션의 위치 칸).
    - 서버 실패 문구는 지금처럼 화면에 남긴다(2.6초 뒤 사라지면 결과를 못 본다).
12. 바코드입고: 찍으면 멈추지 않고 바로 입고한다. 바코드 칸은 비우고 포커스를 유지한다.
    - 정해진 선반이 있으면 그 선반에 넣고 `<상품> 1개 → Z-02-09`.
    - 없으면 입고존에 넣고 `<상품> 1개 입고 · 정해진 선반이 없어 적치에 남겼어요`. 선반을 묻지 않는다.
    - 정해진 선반을 읽지 못하면(조회 실패) 입고하지 않고 오류를 보인다. 없는 것으로 보고 입고존에 넣지 않는다.
13. 정해진 선반은 등록된 선반일 때만 있는 것으로 본다(`usualShelfId` 가 있을 때). 가져온 위치 글자가 등록된 선반이 아니면 세 화면 모두 정해진 선반이 없는 상품으로 다룬다 — 칸은 비워 두고, 고르면 기억한다.
14. 인쇄대기 창의 미입고 줄 입고
    - 미입고 줄마다 `들어갈 선반` 칸(1~7 과 같은 콤보박스). 정해진 선반이 있으면 미리 채운다. 정해진 선반은 입고 창고 기준이라 창고를 바꾸면 다시 읽고 적던 값은 비운다.
    - 비워 둔 줄은 입고존으로. 정해진 선반이 있는 줄을 비우면 9번대로 막는다. `입고하고 인쇄` 도 같은 규칙, `입고 없이 인쇄` 는 선반을 보지 않는다.
    - 매수만큼 입고한다. 알림 `미입고 2줄 입고 · 선반 1줄, 적치에 남김 1줄`.
    - 입고된 줄에는 들어간 곳을 보인다: 선반 번호 또는 `입고존 · 적치 대기`. DB 에 새로 저장하지 않고, 고른 창고에서 그 상품이 가장 최근에 입고된 줄로 읽는다. 적치가 끝났거나 입고 기록이 없으면 `-`.
15. 시안의 `찍어 보기` 단추는 스캐너 대신이라 만들지 않는다.
16. 물류앱 `3. 적치` 화면(시안 `Main.dc.html` 의 isPut)
    - 첫 화면 `3 적치` 를 켠다. 설명은 남은 것이 있으면 `선반에 안 넣은 물건을 넣어요`, 없으면 `선반에 안 넣은 물건이 없어요`, 오른쪽에 `N건`. 4번 반품 설명은 `아직 준비 중이에요`.
    - 왼쪽 목록: 상품, 들어온 곳, 남은 수량, 정해진 선반(없으면 `없음`). **같은 상품은 한 줄로 합친다**(바코드로 30번 찍어도 한 줄 30개). 들어온 곳은 `상품 입고 · 어제` / `발주 입고 · …` / `선적 상자 · …`(서버가 개별·바코드·인쇄대기를 구분해 두지 않는다), 섞이면 가장 최근 것.
    - 오른쪽: 상품, 넣을 수량(남은 전부), 정해진 선반, `선반 바코드를 찍어 주세요` 칸(1~6 과 같은 콤보박스, 포커스). 선반이 정해지면 바로 넣고 `<상품> 8개 → C-05-02`(기억했으면 ` · 이 상품의 선반으로 기억해요`)를 알린 뒤 다음 줄을 고른다. 안내는 `처음 넣은 선반을 이 상품의 선반으로 기억해요` / `다른 선반에 넣어도 정해진 선반은 그대로예요`.
    - 비면 `선반에 넣을 물건이 없어요`. 넣을 수 없는 줄(서버의 `canPutaway: false`)은 고를 수 없고 이유를 보인다. 목록이 잘리면 다음 쪽까지 읽는다.
    - 상품 입고 창과 인쇄대기 창 오른쪽 위에 `적치 N건` 단추. 거기서 열면 창 위에 겹쳐 열어 하던 입력이 남고, `상품 입고로` / `인쇄대기 목록으로` 로 돌아간다. 첫 화면에서 열면 `처음 화면`(Esc)만 있다.
17. `바코드 인쇄대기 추가` 체크박스와 그 처음 상태(물류앱 개별 켜짐, 바코드 꺼짐, 바꾸면 기억)는 지금 그대로 둔다.
18. 개별입고 화면 배치
    - `입고하기` 는 창 맨 아래 줄 가운데에 고정한다. 옵션이 많으면 옵션 목록만 스크롤되고 제목 줄과 단추는 늘 보인다.
    - 단추 밑 설명 글은 두지 않는다. `위치` 제목 옆 물음표 단추(`위치 도움말`)를 누르면 도움말이 열리고, 다시 누르거나 바깥을 누르거나 Esc 로 닫힌다(Esc 는 창을 닫지 않는다). 문구: `선반까지 한 번에 넣을 수 있어요` / `정해진 선반이 있으면 미리 채워져요.` / `다른 선반에 넣으려면 번호를 적거나 찍어 주세요.` / `정해진 선반이 없는 상품은 비워 둬도 돼요. 적치에서 나중에 넣을 수 있어요.`
    - 관리자 웹도 같다. 출고 창의 배치는 바꾸지 않는다.
19. 이번 범위가 아닌 것: 출고 창(화면과 요청 본문이 지금 그대로), 옛 `/putaway` 화면, 발주 입고, 선적 상자 입고, 적치 수량 나누기, 새 적치 화면에서의 적치 취소.

20. 선반 변경 (물류앱 `옵션 수정` 창)
    - `옵션명` 아래 `정해진 선반` 줄. 선반 번호(없으면 `없음`)가 테두리 있는 칸 모양의 단추이고 오른쪽 끝에 연필 그림이 있다. 올리면 배경이 연한 회색, 테두리와 연필이 조금 진해진다(파란색 아님). 옆에 `선반 내역` 단추.
    - 누르면 `선반 변경` 창(w2). 안내 `정해진 선반을 새 선반으로 바꿔요` / `다음부터 입고할 때 새 선반이 미리 채워져요`. 줄: `옵션명`, `정해진 선반`, `새 선반`.
    - `새 선반` 은 `ShelfField` 를 그대로 쓴다. 빈칸 글씨 `예: A-01-02`(얇고 연한 회색), 비었을 때 목록 아래 글 `선반 바코드를 찍거나 번호를 적어 주세요`, 칸 밑 글은 입고용 문구 대신 고르면 `새로 정할 선반이에요`, 지금 선반이면 `지금 정해진 선반이에요`.
    - 체크 `지금 있는 물건도 새 선반으로 옮기기`(처음부터 켜짐, 옮길 물건이 없으면 숨김). 표는 `현재 위치`·`현재 수량`·`옮길 수량`. 켜면 다른 선반의 정상 재고를 전부 옮긴다. 끄면 정해진 선반만 바뀐다. 재고가 없으면 `재고가 없어서 정해진 선반만 바꿔요`.
    - 입고존 같은 시스템 자리의 재고는 여기서 옮기지 않는다(적치 대기 줄이 어긋난다). 표에는 보이고 옮길 수량 칸에 `적치에서 넣어요`.
    - `변경하기`. 비면 `새 선반을 넣어 주세요`, 없으면 `없는 선반이에요 <적은 글자>`, 지금 선반이고 옮길 것도 없으면 `이미 정해진 선반이에요`. 성공하면 창을 닫고 수정 창으로 돌아와 `<옵션> 정해진 선반 변경 → <선반>`(옮겼으면 ` · N개 옮김`).
    - 물건 옮기기와 선반 바꾸기는 한 번에 되거나 둘 다 안 된다. 결과를 모르면 같은 키와 본문으로 다시 확인한다. 권한은 `inventory.stock.operate`, 없으면 단추가 아니라 글자로 보인다.
    - 다른 창고의 선반이 정해져 있는 상품은 바꾸지 않는다: 409 `다른 창고에 정해진 선반이 있어요`.
21. 선반 내역 (물류앱)
    - `선반 내역` 창. 상품명·옵션명, 고르기 단추 `전체`·`정해진 선반 변경`·`물건 옮김`, 표 `일시`·`내용`·`이전 선반`·`바뀐 선반`·`옮긴 수량`·`작업자`. 최근 것부터. 더 있으면 `더 보기`.
    - `물건 옮김` 은 이미 있는 이동 기록(같은 창고 안 MOVE)을 읽는다. `정해진 선반 변경` 은 새 표에 남긴 것만 보이므로 배포 뒤의 것부터 나온다. 선반을 처음 기억한 것도 남긴다(이전 선반 `없음`).
    - 작업자 이름은 앱에 이미 있는 이름 조회(`domains/inbound/staffNames.tsx`)를 쓴다. 기록에 작업자가 없으면 `-`.
    - 빈 문구 `아직 선반이 바뀐 적이 없어요` / `정해진 선반이 바뀐 적이 없어요` / `선반을 옮긴 적이 없어요`.
    - 내역이 있는 `옵션 내역` 창은 바꾸지 않는다. 관리자 웹에는 넣지 않는다.

## Global Constraints

- 공개 레포다. 코드·주석·커밋·문서에 외부 주문관리 프로그램 이름, 테넌트 값, 이슈 번호를 적지 않는다. 커밋에 공동저자 줄을 넣지 않는다.
- 새 주석은 꼭 필요한 로직 한 줄만. 특수 인용부호 금지. 있는 주석은 지우지 않는다.
- 논리 단위 사이와 return 앞에 빈 줄. 한 줄 for-if 금지. 화면 문구는 위 Spec 글자 그대로.
- core: 서비스는 `@app/shared` 도메인 예외, 트랜잭션은 `this.dbService.run(cb, tx)`, `any`/`as` 금지, 인벤토리 새 쿼리는 `db.query.*` 금지. DB 스키마 변경은 Task 8 의 새 표 하나뿐이다(추가만).
- `locationId` 가 없는 `/inbound/simple` 과 `shelves` 가 없는 `/inventory/label-queue/receive` 요청의 동작·멱등 해시·이벤트 키는 지금과 같아야 한다(배포된 앱이 계속 쓴다).
- 테스트는 바꾼 스펙 파일만, `--maxWorkers=2`. 전체 스위트·로컬 서버·도커를 띄우지 않는다. DB 통합 스펙은 작성만 하고 실행하지 못했다고 보고한다.
- 배포 순서: core DB 마이그레이션 → core → 관리자 웹 → 물류앱. 새 core 는 입고·적치하며 선반을 기억할 때 새 표에 적으므로 마이그레이션이 먼저다. 옛 core 는 `locationId`·`shelves` 를 버리고 입고존에 넣는다.

## Review Focus

1. 재고가 두 선반에 있을 때 `shelfPosition`(코드순 첫 선반)을 정해진 선반으로 잘못 쓰는 것 → Task 1 의 `usualShelfCode`.
2. 서로 다른 선반의 여러 옵션을 한 번에 입고할 때 회차 헤더·작업 로그가 틀린 선반을 가리키는 것 → 섞이면 null.
3. 두 관리자가 같은 선반을 동시에 만드는 것 → 이미 있으면 그 선반을 돌려준다.
4. 스캐너가 코드 뒤에 Enter 를 보낼 때, 검색 응답이 아직 안 왔는데 없는 위치로 판정하거나 입고가 저장되는 것 → 정확 일치 조회를 기다린다.
5. 결과를 모르는 채 다시 시도할 때 멱등 키가 바뀌어 두 번 입고되는 것 → 본문이 같으면 같은 키.
6. 정해진 선반 조회가 실패했는데 없음으로 보고 조용히 입고존에 넣는 것 → 조회 실패면 입고하지 않는다.

---

### Task 1: core — 품목별 선반 입고, 정해진 선반 내려주기, 선반 한 칸 만들기

**Files:**
- Modify: `apps/core/src/modules/inventory/inbound/dto/simple-inbound.dto.ts`, `inbound/kernel/inbound-receipt.kernel.ts`, `inbound/services/inbound.service.ts`
- Modify: `apps/core/src/modules/inventory/stock-projection/dto/stock-summary-by-group.dto.ts`, `services/stock-projection.reader.ts`, `services/group-stock-summaries.ts`
- Modify: `apps/core/src/modules/inventory/core/dto/location-create.dto.ts`, `services/location.service.ts`, `controllers/location.controller.ts`, `controllers/warehouse-work-context.controller.ts`
- Test: `inbound/services/inbound.service.idempotency.spec.ts`(또는 새 `inbound-to-shelf.spec.ts`), 새 `inbound/services/inbound-to-shelf.integration.spec.ts`, `stock-projection/services/group-stock-summaries.spec.ts`, `core/services/location.service.spec.ts`, `core/controllers/warehouse-work-context.checkpoint.spec.ts`

**Produces:**
- `SimpleInboundItemDto.locationId?: string(uuid)`, `SimpleInboundItemDto.rememberAsUsual?: boolean`. 입고 응답 모양은 그대로.
- `ArrivalLineInput.locationId?: string` — 있으면 그 줄의 RECEIVE·`originLocationId` 가 이 선반. 재고 잠금 뒤 `lockWorkLocations` 로 잠그고 검증한다: 없음·다른 창고·중지·시스템 자리는 `BadRequestError('이 선반에는 넣을 수 없어요. 선반을 다시 골라 주세요')`. 입고존은 선반 없는 줄이 있을 때만 구한다.
- 회차 헤더 `locationId`·작업 로그 `toLocationId`: 모든 줄이 같은 자리면 그 자리, 섞이면 null.
- `simpleInbound` 는 `rememberAsUsual === true && locationId` 인 줄에 `rememberUsualShelf(tx, skuId, locationId, warehouseId)` 를 같은 트랜잭션에서 부른다. `simple-fullscan` 도 같은 DTO 를 쓰므로 선반을 똑같이 따른다(조용히 버리지 않는다).
- by-group 응답 `skus[].usualShelfCode: string | null` — `skus.primaryLocationId` 가 그 창고의 사용 중인 일반 로케이션이면 그 코드, 아니면 `skuShelfPositions.positionCode`, 둘 다 없으면 null. `shelfPosition` 은 바꾸지 않는다.
- `GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId` 응답에 `usualShelfCode: string | null` 추가(by-group 과 같은 규칙, 그 창고에 재고 기록이 없는 새 상품도 내려준다). 기존 필드는 그대로.
- `POST /locations/warehouses/:warehouseId/shelves` `{ code }` → `{ id, code }`, `@RequirePermission('inventory.master.write')`. `readShelfCode(normalizePositionCode(code))` 가 `exact`·`fixed(zero-pad)` 일 때만 받는다(그 밖은 `BadRequestError('선반 번호는 A-01-02처럼 적어 주세요')`). 열이 없으면 `BadRequestError('Q열이 없어요. 번호를 다시 확인해 주세요')`. 랙이 없으면 그 칸 하나만 가진 랙을 만든다. 같은 코드의 사용 중인 일반 로케이션이 이미 있으면 그것을 돌려주고, 중지·시스템이면 `ConflictError('쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요')`. 동시 생성은 `onConflictDoNothing` 뒤 다시 읽는다.
- `GET /inventory/work-context` 의 `permissions.createShelf: boolean` (`inventory.master.write`).

- [ ] Step 1: 실패하는 유닛 스펙 — DTO 가 uuid 아닌 `locationId` 를 거절, 선반 없는 요청이 커널에 `locationId` 키를 넘기지 않음, `usualShelfCode` 매핑, 잘못된 코드/없는 열 문구, `createShelf` 권한 판정.
- [ ] Step 2: 구현.
- [ ] Step 3: 통합 스펙 작성(`describeIfDb` 관례) — 두 옵션을 다른 두 선반에 입고하면 각 선반 원장이 늘고 입고존은 0, 적치 대기 0, 헤더 null / 정해진 선반이 없으면 기억하고 있으면 그대로 / 다른 창고·중지·시스템 선반은 400 이고 원장이 안 바뀜 / 선반 입고를 취소하면 그 선반에서 빠짐 / 새 랙까지 만들기와 같은 코드 두 번 만들기.
- [ ] Step 4: `npx jest --maxWorkers=2 <바꾼 유닛 스펙>` 통과, `route-classification.spec.ts` 통과.
- [ ] Step 5: 커밋.

### Task 2: core 보강 — 정해진 선반 id, 인쇄대기 입고의 선반

**Files:**
- Modify: `apps/core/src/modules/inventory/core/services/usual-shelf.ts`, `stock-projection/dto/stock-summary-by-group.dto.ts`, `stock-projection/services/{stock-projection.reader,group-stock-summaries}.ts`
- Modify: `inbound/dto/putaway-pending.dto.ts`, `inbound/services/{inbound-putaway.reader,inbound.service}.ts`, 적치 DTO·컨트롤러
- Modify: `apps/core/src/modules/inventory/label-queue/label-queue.{dto,controller,service,manager,reader}.ts`
- Test: 위 파일의 유닛 스펙, `label-queue/label-queue.receive.integration.spec.ts`

**Produces:**
- by-group `skus[]` 와 `GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId` 에 `usualShelfId: string | null`, `canRememberUsual: boolean` 추가. id 가 있으면 `usualShelfCode` 는 그 선반의 등록된 코드, 등록된 선반이 아니면 id 는 null 이고 `usualShelfCode` 는 지금처럼 가져온 글자. `rememberInboundShelf` 와 같은 판정 함수를 쓴다. `canRememberUsual` 은 고른 선반을 서버가 실제로 기억할 수 있을 때만 true.
- `GET /inventory/label-queue?sort=&warehouseId=` — `warehouseId`(선택)를 주면 줄마다 `usualShelfId`, `usualShelfCode`, `canRememberUsual`, 입고됨 줄의 `landed: { code: string | null, pending: boolean } | null`. 안 주면 지금 응답 그대로.
- `LabelQueueReceiveDto.shelves?: { id: uuid; locationId: uuid; rememberAsUsual?: boolean }[]` — `ids` 에 없는 id 나 겹친 id 는 400. `simpleInbound` 품목의 `locationId`·`rememberAsUsual` 로 넘겨 같은 검사와 기억 규칙을 쓴다. `shelves` 가 있을 때만 id 순으로 정렬해 멱등 본문에 넣는다. 응답은 그대로.

- `GET /inbound/putaway/pending` 의 줄마다 `productName`(상품 묶음 이름, 없으면 SKU 이름) 추가. `usualLocationCode`·`canRememberUsual` 도 위와 같은 판정으로 맞춰 입고 창과 적치 화면이 같은 선반을 보이게 한다.
- `POST /inbound/putaway/batch` `{ lines: { lineId, quantity }[](1~200), toLocationId, shelfInput?, rememberAsUsual?, idempotencyKey, contractVersion? }` → `{ success, usualShelfSet, workLogIds }`. 기존 `/inbound/putaway` 와 같은 권한·검사·커널을 쓰고 전부 넣거나 전부 안 넣는다. 줄은 id 순으로 잠그고, 한 요청의 줄은 모두 같은 상품·같은 창고여야 한다(아니면 400). 겹친 줄은 400.
- 적치에서 기억할 때도 가져온 위치가 등록된 선반이면 덮지 않는다(`rememberInboundShelf` 와 같은 규칙).

- [ ] Step 1: 실패하는 유닛 스펙 — id 판정(정확 일치·0 채우기·미등록 글자·다른 창고·중지), `shelves` 모양 검사, `shelves` 없는 요청의 해시와 `simpleInbound` 인자가 그대로, 묶음 적치의 모양 검사와 줄마다 다른 이벤트 키.
- [ ] Step 2: 구현.
- [ ] Step 3: 통합 스펙 작성 — 두 줄 가운데 한 줄만 선반이면 하나는 선반, 하나는 입고존·적치 대기 / 잘못된 선반이면 줄과 원장이 그대로 / `landed` 네 경우(선반, 적치 대기, 적치 끝, 기록 없음) / 묶음 적치에서 한 줄이 틀리면 모두 그대로.
- [ ] Step 4: 바꾼 유닛 스펙과 타입 검사 통과. 커밋.

### Task 3: 물류앱 — 위치 칸 콤보박스와 입고 창

**Files:**
- Create: `native/warehouse-app/src/stock/shelfCode.ts`(+`.test.ts`), `native/warehouse-app/src/stock/ShelfField.tsx`(+`.test.tsx`)
- Modify: `stock/IoDialog.tsx`, `stock/IoDialog.test.tsx`, `stock/types.ts`, `stock/stock.css`, `stock/__fixtures__/renderStock.tsx`, `domains/inbound/types.ts`, `core/operations/OperationContext.tsx`

**Consumes:** Task 1·2 의 API 전부. 기존 `useLocationSearch(warehouseId, term, 'putaway-destination')`, `findShelfByCode`, `useWorkPermissions`, `GET /inventory/stocks/sku/:skuId/warehouse/:warehouseId`, `GET /locations/warehouses/:id/columns`·`/racks?columnName=`.

**Produces:**
- `parseShelfCode(text: string): string | null` — `z0211`·`z-2-11`·`Z-02-11` → `Z-02-11`, `cc0401` → `CC-04-01`, 세 자리 칸 `a-01-105` → `A-01-105`, 못 읽으면 null. 랙·칸 0 과 0 을 덧붙인 세 자리 칸(`Z-01-005`)도 null(서버와 같다).
- `<ShelfField sku warehouseId value={Shelf | null} text invalid canCreate onText onPick(shelf, created) onDone />`, `type Shelf = { id: string; code: string }`. `role="combobox"` + `listbox`/`option`, `aria-activedescendant`, `aria-invalid`.

- [ ] Step 1: `parseShelfCode` 실패 스펙 → 구현.
- [ ] Step 2: `ShelfField` 스펙 — Spec 1~7 각각, Enter 만으로 생성 요청이 나가지 않음, 검색 중 Enter 는 정확 일치 조회 뒤 고름, Esc 가 창을 닫지 않음.
- [ ] Step 3: `IoDialog` 스펙 — 요청 본문 `items: [{ skuId, quantity, locationId, rememberAsUsual?, memo? }]`(선반을 골랐고 `canRememberUsual` 일 때만 `rememberAsUsual: true`), 선반을 비운 품목은 `locationId` 키 자체가 없음, Spec 9·10·11, 출고 창의 본문·화면이 그대로. 바코드입고는 Spec 12 각 줄.
- [ ] Step 4: 구현. 하이픈 없이 적은 말은 `parseShelfCode` 로 바꾸거나 열·랙까지만 끊어(`z02` → `Z-02`) 검색한다. 모양은 시안: 목록 너비 290px, 둥근 10px, 줄 높이 38px, 빨간 테두리 `#d70015`.
- [ ] Step 5: `npx vitest run --maxWorkers=2 <바꾼 스펙>`, `npx tsc -b` 통과. 커밋.

### Task 4: 물류앱 — 인쇄대기 창 입고

**Files:**
- Modify: `native/warehouse-app/src/stock/{LabelQueueWindow.tsx,LabelQueueWindow.test.tsx,labelQueue.ts,stock.css}`

**Consumes:** Task 2 의 인쇄대기 API, Task 3 의 `ShelfField`.

- [ ] Step 1: 실패 스펙 — Spec 14 각 줄, 결과를 모를 때 다시 보내는 본문에 `shelves` 가 그대로 남음, 창고를 바꾸면 적던 선반이 비워짐.
- [ ] Step 2: 구현. 바꾼 스펙과 `npx tsc -b` 통과. 커밋.

### Task 5: 물류앱 — 적치 화면

**Files:**
- Create: `native/warehouse-app/src/stock/PutawayView.tsx`(+`.test.tsx`)
- Modify: `ship/ShipHome.tsx`, `app/routeTree.tsx`(새 경로 `/stock/putaway`), `stock/{IoDialog,LabelQueueWindow}.tsx`, `domains/inbound/{queries,types,SaveToast}`, `core/operations/{pendingWork,operationResult}.ts`

**Consumes:** Task 2 의 pending·묶음 적치 API, Task 3 의 `ShelfField`. Spec 10 의 단추와 16.

- [ ] Step 1: 실패 스펙 — Spec 16 각 줄, 단추를 누르면 그 상품이 골라짐, 돌아오면 입고 창 입력이 남음, 스캐너 Enter 가 알림 단추를 누르지 않음, 실패하면 줄과 선반이 남고 같은 키로 다시 보냄.
- [ ] Step 2: 구현. 바꾼 스펙과 `npx tsc -b` 통과. 커밋.

### Task 6: 관리자 웹 — 같은 입고 창과 인쇄대기 창

**Files:**
- Create: `apps/admin-web/src/features/inventory/status/components/dialogs/shelf-field.tsx`(+`.render.spec.tsx`), `status/utils/shelf-code.ts`(+`.spec.ts`)
- Modify: `features/inventory/label-queue/{components/label-queue-page.tsx,components/label-queue-page.render.spec.tsx,hooks/use-label-queue.ts}`, `lib/api/domains/inventory/label-queue.client.ts`
- Modify: `dialogs/io-dialog.tsx`, `io-dialog.render.spec.tsx`, `lib/types/dto/inventory.ts`, `lib/api/domains/inventory/locations.client.ts`, `lib/services/inventory/mutations.ts`, `status/utils/pending-io.ts`, `status/utils/__fixtures__/stock.ts`

**Consumes:** Task 1·2 의 API. Task 3·4 의 동작과 문구를 똑같이 따른다(두 앱은 서로 import 하지 않는다).

**Produces:** `useCreateShelf`(`.permission = ['inventory.master.write']`), `locationsClient.createShelf(warehouseId, code)`. 새로 만들기는 `canRun(useCreateShelf)` 로 판정.

- [ ] Step 1: 실패 스펙 — Task 3 의 Step 2·3, Task 4 의 Step 1 과 같은 항목. 입력 오류는 sonner `toast.error` + `aria-invalid`.
- [ ] Step 2: 구현. 결과 확인 중(`pending`)과 또 입고할까요? 흐름이 선반을 잃지 않게 `IoLine` 에 선반을 싣고, 성공 문구에 선반을 붙인다.
- [ ] Step 3: `npm run test:admin-web -- --maxWorkers=2 <바꾼 스펙>` 와 `mutation-guard.gate.spec.ts` 통과. 커밋.

### Task 8: core — 정해진 선반 바꾸기와 선반 내역

**Files:**
- Modify: `apps/core/src/modules/inventory/schema/inventory.schema.ts`, `core/services/usual-shelf.ts`, `movement/{controllers,services,dto}`, `inbound/services/inbound.service.ts`(기억할 때 작업자 넘김)
- Create: `apps/core/drizzle/<timestamp>_add-sku-shelf-changes.sql`(`npm run db:generate:core -- --name add-sku-shelf-changes`, DB 접속 없음. 적용하지 않는다)

**Produces:**
- 표 `sku_shelf_changes`: `id`, `sku_id`(cascade), `warehouse_id`, `from_location_id`·`to_location_id`(set null), `from_code`·`to_code`(그때 번호를 남김), `actor_id` null 가능, `occurred_at`. 색인 `(sku_id, warehouse_id, occurred_at)`.
- `POST /movement/usual-shelf` `{skuId, warehouseId, toLocationId, moves: [{fromLocationId, quantity}], idempotencyKey, contractVersion: 2}` → `{changed: boolean, movedQuantity: number, toCode: string}`. 권한 `inventory.stock.operate`. `moves` 는 비어도 된다.
- `GET /movement/shelf-history?skuId=&warehouseId=&kind=all|usual|move&cursor=` → `{items: [{id, kind, occurredAt, fromCode, toCode, quantity: number|null, actorId: string|null}], nextCursor: string|null}`. 한 쪽 50건. 권한 `inventory.stock.read`.

- [ ] Step 1: 실패 스펙 — 선반만 바꿈 / 물건과 함께 옮김 / 수량이 모자라면 선반도 안 바뀜 / 같은 키 재시도는 한 번만 / 다른 창고·중지·시스템 도착 선반은 400 / 시스템 자리에서 옮기기는 400 / 다른 창고에 정해져 있으면 409 / 가져온 상품위치만 있던 상품은 그 번호가 `fromCode` / 처음 기억한 선반도 기록 / 내역은 두 종류를 시각순으로 섞고 쪽을 넘겨도 빠지거나 겹치지 않음.
- [ ] Step 2: 구현. 이동은 `moveImmediately` 의 안쪽을 같은 트랜잭션으로 함께 쓴다(기존 `/movement/move` 의 응답·멱등 해시·이벤트 키는 그대로). 잠금 순서는 재고 → 상품변형 → 로케이션.
- [ ] Step 3: 생성된 SQL 이 추가만 있는지 읽는다. 유닛 스펙·`route-classification.spec.ts` 통과, 통합 스펙은 작성만. 스키마·SQL·meta 를 한 커밋에.

### Task 9: 물류앱 — 선반 변경과 선반 내역

**Files:**
- Create: `native/warehouse-app/src/stock/{ShelfChangeDialog,ShelfHistoryDialog}.tsx`(+`.test.tsx`)
- Modify: `stock/{SkuEditDialog,StockListPage,ShelfField}.tsx`, `stock/stock.css`, `core/operations/{pendingWork,operationResult,operationRunner}.ts`

**Consumes:** Task 8 의 두 API, `ShelfField`, `staffNames`.

- [ ] Step 1: 실패 스펙 — Spec 20·21 각 줄, Esc 는 맨 위 창만 닫음, 수정 창에 적던 옵션명이 남음, 결과를 모르면 같은 본문으로 다시 확인, 권한이 없으면 단추 없음.
- [ ] Step 2: 구현. 바꾼 스펙과 `npx tsc -b` 통과. 커밋.

### Task 7: 마지막 확인 (Task 8·9 뒤)

- [ ] 루트 `npm run type-check`, 물류앱 `npx tsc -b`, 관리자 웹 타입 검사 각각 한 번.
- [ ] core 통합 스펙 실행(로컬 postgres 필요 — 사용자 확인 뒤).
- [ ] 브랜치 전체 Codex 리뷰, 지적 반영, 커밋.
