# 셀메이트 → Core/Medusa 재고 동기화 · 입고예정 파이프라인

셀메이트(창고관리)에서 받은 재고 CSV 를 Core/Medusa 에 반영하는 스크립트 모음과 실행 순서. 두 갈래다:

- **Ⓐ 재고 동기화 (일일)** — 재고량을 WMS 로 강제 동기화하고 변동분 이벤트를 재발행해 **품절 처리**가 돌게 한다.
- **Ⓑ 예약 정리 (일일, Ⓐ 직전)** — Medusa 에 영원히 남는 예약(reservation)을 걷어내고 `reserved` 카운터를 예약 원장과 정합시킨다. 안 하면 재고가 이중으로 깎인다.
- **Ⓒ 상자 종결 (일일, Ⓐ 직후)** — core 에 열린 채 남은 출고 상자를 닫고 거기 붙들린 예약을 푼다. Ⓑ 가 Medusa 쪽이라면 Ⓒ 는 **core 쪽 같은 병**이다.
- **Ⓖ 재고 배정 맞추기 (일일, Ⓒ 다음)** — Ⓐ·Ⓒ 처럼 원장·예약을 직접 쓰는 스크립트는 재고 배정을 맞추지 않는다. 그 뒤에 한 번 맞춰 기다리던 주문이 재고를 받게 한다.
- **①③ 입고예정 (재고 동기화 때마다)** — 셀메이트 CSV 의 `입고예정일` 을 core 발주 라인으로 넣고(①) Medusa 로 옮겨(③) **스토어프론트에 입고예정일을 표시**한다.
- **Ⓓ 기한 지난 발주 종결 (수시, ③ 직전)** — 예정일이 지났는데 미수령인 발주 라인을 잔량 포기로 닫는다. 안 하면 ③ 이 볼 후보가 과거로 오염된다.
- **Ⓔ 선반 위치 (재고 동기화 때마다, Ⓐ 다음)** — 셀메이트 CSV 의 `상품위치` 를 core `sku_shelf_positions` 에 넣는다. **한진 송장 품목 줄의 `[CC-02-02]` 위치가 여기서 나온다.** 빼먹으면 새 상품·옮긴 상품의 송장에 `[RECEIVING_DEFAULT]` 가 찍힌다.
- **Ⓕ 로케이션 마스터 (재고 동기화 때마다, Ⓔ 다음)** — Ⓔ 로 들어온 선반 코드 중 아직 로케이션이 없는 칸을 판매 창고에 만든다. 빼먹으면 셀메이트에 새로 쓴 칸(랙 끝 번호를 넘는 칸)이 로케이션으로 이어지지 않아 적치 스캔이 그 칸을 못 잡고, 컷오버 판정에 `로케이션이 없는 선반 코드` 가 뜬다.

> ⛔ **컷오버 시각 T 뒤에는 이 파이프라인을 돌리지 않는다** — 무엇을 언제 멈추는지는 `docs/runbooks/sellmate-cutover-phase1.md` §4-5(#1251). 특히 `sync-stock` 은 T 뒤 한 번만 돌아도 core 원장을 되돌린다.

> 이 문서는 "나중에 다시 돌릴 때 / Claude 에게 시킬 때" 를 위한 런북이다. 각 스크립트는 멱등(중복 실행 안전)하게 작성돼 있다.

## 전체 그림

```
셀메이트 재고 CSV (EUC-KR, "상품코드(카페)" + "미발송주문수" 포함해서 다운로드)
   │
   │ Ⓑ clear-reservations   (스냅샷 이전 Medusa 예약 해제 — Ⓐ 보다 먼저)
   │ Ⓐ import-products → sync-stock → recalc-sellable   (재고 동기화 + 이벤트 발행)
   │      ↑ 반영값 = 현재재고 − 미발송주문수
   │ Ⓒ close-shipped-shipments  (core 유령 예약 해제 — Ⓐ 다음)
   │ Ⓖ settle-stock-allocation  (재고 배정 맞추기 — Ⓒ 다음, scripts/ops)
   │ Ⓔ load-shelf-positions     (상품위치 → sku_shelf_positions, 송장 품목 줄 위치 — Ⓐ 다음)
   │ Ⓕ build-location-master    (새 선반 코드 → 판매 창고 로케이션 — Ⓔ 다음)
   ▼
core: skus / stock_events / stock_ledgers → ProductSellableQuantityChanged
   ▼
channel-adapter inbox → Medusa 재고 반영 (품절 처리)

core 발주 입력
   ▼
core: purchase_orders / purchase_order_lines (발주 라인이 입고예정, ADR-0039) ─┐
                                                                               │
셀메이트 재고 CSV                                                              │
   │ ② match-sku-to-variant.ts           (셀메이트 재고 CSV의 sku ↔ Medusa variant 매칭)
   ▼
core: product_variant_sku_links          (SKU 구성 매칭, admin "매칭"과 동일) ─┘
   │
   │ ③ (폐지, #1240) 투영 → 이벤트 → channel-adapter 소비자가 Medusa variant.metadata 를 채운다
   ▼
Medusa: variant.metadata.inboundDate / inboundApproximate
   │
   ▼
스토어프론트 restock-notice UI  "○월 ○일 입고 예정"
```

**핵심 매칭 다리**: 셀메이트 `상품코드(카페)`(cafe24 코드, 예 `P0000GYJ`) = Medusa `variant.barcode` 앞 8자. 이걸로 창고 sku ↔ 판매 variant 를 자동 연결한다 (창고/판매가 코드 체계가 달라 이 다리 없이는 매칭 불가).

**카페코드가 뭔지** — 셀메이트가 관리하는 코드가 아니라 **두 시스템이 같은 조상(cafe24)을 가졌다는 흔적**이다. Medusa 상품은 cafe24 에서 이관돼 `variant.barcode` 에 그 코드가 남았고, 셀메이트는 `상품코드(카페)` 컬럼에 참조용으로 들고 있다. 그래서 **cafe24 이후 셀메이트에만 추가된 상품은 이 값이 비어 있는 게 정상**이다 (2026-07-21 기준 4,002행). 이런 건 카페코드로는 영영 못 붙으므로 `옵션코드`(규칙 C)나 수동 매칭이 필요하다.

카페코드는 **상품** 단위라, 옵션이 여러 개인 상품은 카페코드 하나에 variant 가 여러 개 걸린다. 이때는 **옵션명**으로 한 번 더 가른다 (②의 규칙 B).

## 사전 준비 (공통)

- **live RDS 터널**: `cd deployments/lcnine/services && npx sst tunnel --stage live` (sudo, 유지)
- **DB 접속**: host/secret 은 메모리 `lcnine-services live` 참조. 비번은 Secrets Manager `lcnine-services-live-DbProxySecret-bazfzmnx` 에서 런타임 조회 (파일에 박지 말 것).
- **Medusa Admin**: `MEDUSA_API_URL=https://medusa.almondyoung.com`, `MEDUSA_API_KEY` = `cd deployments/lcnine/services && npx sst secret list --stage live | grep MedusaApiKey`
  - 옛 `medusa.almondyoung-next.com` 은 NXDOMAIN 이다 (도메인 이관). curl 이 `HTTP 000` 이면 여기부터 확인.
  - 인증은 **HTTP Basic** — `curl -u "$MEDUSA_API_KEY:"`. `x-medusa-access-token` 헤더는 `{"message":"Unauthorized"}` 가 난다.
- **CSV**: 셀메이트에서 컬럼 **상품코드(카페) / 바코드번호(서식) / 상품명 / 옵션명 / 현재재고 / 미발송주문수 / 입고예정일 / 입고예정수량** 포함해 다운로드.
  - ★ **`미발송주문수` 는 필수다.** 셀메이트 `현재재고` 는 아직 안 나간 주문분을 포함한 **물리 재고**라,
    그대로 넣으면 이미 팔린 수량을 다시 파는 셈이 된다. 반영할 값은 **`현재재고 - 미발송주문수`** 이고
    `sync-stock` 이 이 계산을 한다 (음수는 0 = 품절로 clamp, 몇 건인지 찍는다).
    이 열이 없는 CSV 는 스크립트가 **중단**한다 (`ALLOW_NO_UNSHIPPED=1` 로만 우회 — 오버셀 각오할 때만).
    2026-07-29 live 실측: 5,852행 / 현재재고 429,907 중 **미발송 24,094개**, 미발송>현재고인 행 153.
  - CSV 로 받으면 셀메이트가 코드·바코드를 `="P0000EXQ"` 로 감싸서 내보낸다(엑셀이 숫자로 바꾸는 걸 막는 장치).
    `scripts/sellmate/parse.ts` 의 `unarmor()` 가 벗겨내므로 그대로 넣으면 된다. 2026-07-22 이전에는 이걸
    안 벗겨서 `sku_barcodes` 절반과 `sku_groups` 2,319건에 `="..."` 가 그대로 저장됐고, 상품코드가 빈 행은
    전부 `=""` 라는 **한 그룹**으로 뭉쳤다(서로 다른 상품 70개 SKU). 그 잔재는 아직 DB 에 남아 있다.
  - 셀메이트가 **마이너스 재고**(`-1`)를 내보내는 행이 있다. `sync-stock` 은 0 으로 추정하지 않고 중단한다 —
    셀메이트에서 실재고를 정정하는 게 원칙이고, 급하면 그 셀만 0 으로 고친 사본으로 돌린다.
- **러너 사용 권장**: 아래 ②③ 은 `CORE_DB_URL` 을 손으로 만드는 예시지만, 실제로는 러너가 RDS 엔드포인트·시크릿을 런타임 조회해 주입한다. 비번이 transcript 에 안 남는다.
  - `scripts/sellmate/run.sh <stage> <import-products|sync-stock|recalc-sellable|check> <경로>`
  - `scripts/sellmate/inbound-run.sh <stage> <match-sku> [args]`

## Ⓐ-0 동기화 금지 목록 — `scripts/sellmate/excluded.ts`

**셀메이트 재고를 반영하면 안 되는 상품**이 있다. 셀메이트에 재고가 잡혀 있어도 그게 "팔아도 되는 재고" 를
뜻하지 않는 경우다. 동기화하면 재고가 채워지면서 **품절이 풀려 팔린다.**

목록은 `scripts/sellmate/excluded.ts` 에 코드로 박혀 있고, `import-products` 와 `sync-stock` 이 파싱 단계에서
해당 행을 잘라낸다 (실행 시 `⛔ 동기화 제외 N행 — <사유>` 로 찍힘). **런북 문구만으론 사람이 빠뜨리므로
스크립트가 강제한다.**

| 상품                                                                                       | 상품일련번호        | 조치                                                                                                                                        | 등록일     |
| ------------------------------------------------------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `akf쌍커풀테이프`                                                                          | 13248               | **재고동기화 금지 + 품절 유지**                                                                                                             | 2026-07-23 |
| `미스티 래쉬` (중국 소싱, 카페코드 `P0000FJA`)                                             | 13333               | **재고동기화 금지 + 품절 유지**                                                                                                             | 2026-07-23 |
| `씨엠 쌍커풀 테이프` (카페코드 `P0000EAZ`, Medusa `prod_01KT8JM7CESNJAB3C66NV3ERGP` draft) | — (셀메이트에 없음) | **재고동기화 금지 + 품절 유지** — 셀메이트 미등록이라 name pattern 만, 품절은 Medusa `manage_inventory=true` 로 강제 (3 variant 전부 재고0) | 2026-07-24 |
| **앞치마 — 공급처 `중국` 26개** (`APRON_CHINA_SERIALS`)                                    | 11310, 11317, 13018, 13019, 13020, 25999~26005, 26012~26019, 26092~26094, 26099~26101 | **재고동기화 금지** — 주문제작이라 재고를 두지 않고 고객 구매 후 매입한다. 셀메이트 재고 ≠ 판매 가능 재고 | 2026-08-04 |

제외 판정은 **상품일련번호 + 상품명 정규식** 두 갈래다 — 한쪽 열이 비어 있어도 다른 쪽이 잡는다.
추가할 땐 `EXCLUDED_PRODUCT_SERIALS` / `EXCLUDED_NAME_PATTERNS` 양쪽에 사유와 날짜를 남기고 이 표도 갱신한다.

⚠️ **앞치마는 상품명 정규식을 일부러 안 걸었다.** 공급처가 `한국` / `자체제작` 인 앞치마(피부관리사 유니폼,
키스뉴욕, 페더리/블루밍 등 20여 개)는 정상 동기화 대상이라 `/앞치마/` 로 잡으면 같이 죽는다.
**중국 앞치마가 새로 등록되면 상품일련번호를 손으로 추가해야 한다** — 이름만으론 안 걸린다.
셀메이트 상품목록 CSV(`prd_prdLit_*.csv`, `공급처` 열)로 신규분을 뽑는다:

```bash
iconv -f EUC-KR -t UTF-8 prd_prdLit_<날짜>.csv | python3 -c "
import sys,csv
r=csv.reader(sys.stdin); next(r)
for row in r:
    if len(row)>8 and row[1]=='중국' and ('앞치마' in row[2] or '에이프런' in row[2]):
        print(row[0], row[2])
"
```

### ⚠️ "중국 소싱" 이 제외 기준이 아니다 — **통관 형태**로 갈린다

공급처가 중국이라고 다 제외가 아니다. **판매 후에 매입하느냐**가 기준이고, 그건 통관 형태로 드러난다:

| 형태                              | 예                                 | 재고연동  | 판매정책                    |
| --------------------------------- | ---------------------------------- | --------- | --------------------------- |
| **주문제작** — 팔린 뒤에 매입     | 앞치마 (공급처 중국)               | **금지**  | 선판매(`pre_stock_sellable`) |
| **정상통관 해외배송** — 재고 보유 | 마스트 드로잉 볼펜 카트리지 (13548, 13559) | **유지**  | 선판매(마스트 전부 대상, ②-C) |

**볼펜 카트리지는 제외하면 안 된다** (2026-08-04 확인). 공급처는 중국이지만 정상통관으로 들여와 재고를
쌓아두고 파는 상품이라, 재고연동이 끊기면 실물 없는 재고로 팔리거나 반대로 있는 재고가 품절로 굳는다.

**선판매는 켠다** (2026-08-06 정책 변경, 그 전엔 "켜지 않는다" 였다). 마스트 해외상품은 종류 불문 전부
선판매 대상이다(②-C). 재고가 있는 동안은 어차피 플래그가 발동하지 않아 재고대로 팔리고, 재고 0 이 되면
품절로 굳는 대신 선판매로 넘어간다. **동기화 제외(Ⓐ-0)와는 별개다 — 제외는 여전히 걸지 않는다.**

새 상품을 제외할지 판단할 땐 공급처가 아니라 **"이거 주문 들어오고 나서 사오는 건가?"** 를 물어볼 것.

**제외는 "안 건드림" 이지 "품절" 이 아니다.** 품절까지 걸어두려면 별도로:

```bash
NAME_FILTER='akf\s*쌍커풀\s*테이프' bash scripts/sellmate/run.sh live set-sellable-policy <csv> \
  --flag pre_stock_sellable --off --set-manual-oos --apply --out akf.txt
VARIANT_IDS="$(paste -sd, akf.txt)" bash scripts/sellmate/run.sh live recalc-sellable .
```

미스티 래쉬도 같은 절차지만 **2026-07-23 기준 품절 고정을 걸 대상이 없다.** 상태를 남겨둔다:

- Medusa 에 `미스티 래쉬`(handle `894de710-32f7-4092-b952-b7a7dc4a325b`) 가 **`draft` 로 존재**한다. variant 6개
  (`P0000FJA000A`~`000F`) 전부 `manage_inventory=false` / `allow_backorder=false`. draft 라 스토어프론트 노출은 없다.
- Core 매칭은 6옵션 중 3개(LC/8·9·10)에만 있는데, **그 매칭이 가리키는 Medusa variant UUID 3개가 Medusa 에 존재하지 않는다**
  (admin `product-variants?id[]=…` → `count 0`). Core 판정이 `NOT_ACTIVE_VERSION` 인 것도 같은 이야기다. 즉 **유령 매칭**이고,
  실제 draft 상품의 variant 6개는 Core 매칭이 하나도 없다.
- 그래서 `set-sellable-policy --set-manual-oos` 는 유령 variant 에만 걸려 실효가 없다. 걸지 않았다.
- **대신 Medusa 에 직접 `manage_inventory=true` 를 걸었다** (6 variant 전부, `allow_backorder=false` 유지).
  inventory level 이 아예 없어(`location-levels` 0건) available=0 → 품절 확정이다. published 로 바뀌어도 안 팔린다.

```bash
K=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^MedusaApiKey=//p')
# ⚠️ URL 의 <prod_id> 는 handle 이 아니라 `prod_…` id 다. handle 을 넣으면 본문 없는 500 이 난다.
curl -s -u "$K:" -X POST https://medusa.almondyoung.com/admin/products/<prod_id>/variants/<variant_id> \
  -H 'Content-Type: application/json' -d '{"manage_inventory":true,"allow_backorder":false}'
```

⚠️ **published 로 돌리기 전에** 매칭을 정상 variant 로 다시 붙일 것 — 지금은 유령 매칭이라 Core 가
이 상품의 재고를 관리하지 못한다.

일반화하면: **`excluded.ts` 등록은 "셀메이트 재고가 안 들어옴" 까지만 보장한다.** 판매 차단은 Medusa 쪽
`manage_inventory` / `availability_override` 가 하는 일이고, 매칭이 유령이거나 없으면 Core 로는 손댈 수 없다.

`--set-manual-oos` 는 `availability_override='manual_out_of_stock'` 을 건다. 계산기가 **가장 먼저** 보는 값이라
재고·플래그와 무관하게 품절이 된다 (`calculator.ts:98`).

⚠️ **미매칭 품목은 이 방법으로 못 막는다** — variant 를 모르니 정책을 걸 대상이 없다. 2026-07-23 기준
akf쌍커풀테이프 7옵션 중 6개는 매칭돼 품절 처리했고, `혼합(체험)` 1개는 미매칭이다. 이 상품은 Medusa 에서
`draft` 라 스토어프론트에 노출 자체가 안 돼 문제가 없지만, **published 로 바뀌면 그 옵션이 팔릴 수 있다.**

## Ⓑ 예약 정리 (일일, Ⓐ 직전) — `scripts/sellmate/clear-reservations.ts`

**Medusa 에서 예약이 풀리는 유일한 경로는 fulfillment 인데, 우리는 fulfillment 를 만들지 않는다.**
출고는 셀메이트에서 하고 Core `sales_orders.status` 만 직접 UPDATE 하기 때문이다. 그래서 주문 때 잡힌
예약이 영원히 남는다.

### 컷오버 당일 순서 중 Medusa 예약 두 줄 (#1247)

Medusa 예약은 컷오버 시각 T 부터 channel-adapter 의 예약 투영이 맡는다. 이 스크립트는 T 설정 전까지만 쓴다.

- 당일 순서 2번: `clear-reservations` 마지막 실행 → 그 뒤 `set-reservation-cutover --at T --apply`. T 가 설정되면 `clear-reservations --apply` 는 스스로 거부한다(dry-run 은 그대로).
  - **T 는 마지막 `clear-reservations` 의 CSV 스냅샷 시각(파일명에서 읽은 기준 시각) 이상이어야 한다.** 그 스크립트는 기준 시각 이전 주문의 예약을 지운다. T 가 그보다 이르면 [T, 기준 시각) 주문은 예약이 지워졌는데 투영 대상이라, 투영이 예약을 다시 만든다 — 이미 셀메이트 재고(`sync-stock`)에서 빠진 미발송분이 한 번 더 빠진다(이중 차감).
- 당일 순서 6번: **다음 날 아침(04:30 KST 대사 뒤)** 에 `/order/channel-mismatches` 와 판정 스크립트(`cutover-preflight --after-cutover=T`)의 Medusa 축을 본다. 그 전에는 대사 회차가 아직 없어 신선도 줄이 빨갛다.

2026-07-29 live 실측:

|                           |                                                                 |
| ------------------------- | --------------------------------------------------------------- |
| `fulfillment` 테이블      | **0건** (한 번도 만든 적 없음)                                  |
| 살아있는 예약             | **2,830건 / 수량 12,358개** (주문 894건, 6/19~, 전부 `pending`) |
| 예약 > 창고재고인 variant | **197개** ← 재고가 있는데 품절로 보이는 구간                    |

스토어프론트가 보는 값은 `available = stocked - reserved` 다. `sync-stock` 이 `stocked` 를
`현재재고 - 미발송주문수` 로 정확히 맞춰도, **그 미발송분이 예약으로 한 번 더 빠져 이중 차감**된다.
매일 동기화할수록 격차가 벌어진다.

```bash
# dry-run (기본) — CSV 파일명에서 스냅샷 시각을 읽는다
DB_NAME=medusa bash scripts/sellmate/run.sh live clear-reservations <csv>
DB_NAME=medusa bash scripts/sellmate/run.sh live clear-reservations <csv> --apply
```

- **기준은 "출고 여부" 가 아니라 "CSV 스냅샷 시각"** 이다. 그 시점까지의 미발송분은 CSV 의
  `미발송주문수` 로 이미 재고에서 빠졌고 출고분은 `현재재고` 에서 빠졌으니, **스냅샷 이전 예약은
  어느 쪽이든 이중 차감**이다. 스냅샷 이후 예약만 유효하다.
  (Medusa order ↔ Core sales_order 는 orderId 불일치 이력이 있어 출고 판정이 못 미덥다 — 시각은 CSV 자체가 증거다.)
- **Ⓐ 보다 먼저** 돌린다. 순서가 반대면 예약이 남은 채 재고가 내려가 `available` 이 잠깐 음수로 보인다.
- `reservation_item` soft delete → `inventory_level.reserved_quantity` **재정합**을 한 트랜잭션에서 한다.
  재정합 후에도 어긋난 칸이 남으면 부분 반영 없이 전체 롤백한다.
- 멱등: 조건이 `created_at < 기준시각` 고정이고 재정합은 덮어쓰기라 같은 CSV 로 다시 돌려도 안전.
- **정리 대상이 0건이어도 그냥 돌려라.** 카운터 재정합은 예약 삭제와 별개로 매번 실행된다 (아래).

#### ✅ 끝나고 반드시 확인한다 — "완료" 로그는 증거가 아니다

2026-07-31 에 스크립트가 **"856칸 재정합 완료"** 를 찍고도 실제로는 한 칸도 안 고쳐진 사고가 있었다
(컬럼만 쓰고 `raw_reserved_quantity` 를 안 건드림). 고객 신고로만 발견됐다. **아래 2줄을 매번 돌린다.**

```bash
# 1) DB — raw 기준 드리프트가 0 이어야 한다 (컬럼만 보면 안 된다)
psql "$PGURL" -c "select count(*) from inventory_level
  where deleted_at is null and (raw_reserved_quantity->>'value')::numeric <> reserved_quantity;"

# 2) 화면이 보는 값 — 회복 대상 handle 하나를 골라 store API 로 확인. 음수면 아직 안 끝난 것이다.
PK=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^MedusaPublishableKey=//p')
curl -s -H "x-publishable-api-key: $PK" -G https://medusa.almondyoung.com/store/products \
  --data-urlencode "handle=<handle>" --data-urlencode "fields=*variants,+variants.inventory_quantity"
```

2 번이 여전히 옛 값이면 **DB 가 아니라 캐시다** → 아래 「반영은 캐시 2겹」 의 태그 클리어로 간다.

### ★ `reserved` 는 캐시다 — 예약 원장이 정답

Medusa 는 재고를 두 군데 적는다:

|                                         |                                                                    |
| --------------------------------------- | ------------------------------------------------------------------ |
| `reservation_item`                      | 예약 **원장**. 행 하나 = 예약 하나 (soft delete)                    |
| `inventory_level.raw_reserved_quantity` | 그 합계 캐시. **Medusa 가 실제로 읽는 값** (BigNumber JSONB)        |
| `inventory_level.reserved_quantity`     | 같은 값의 **곁다리 사본**. 사람이 psql 로 보기 편한 용도            |

스토어프론트가 보는 값은 `available = stocked − reserved` 라 **캐시가 틀어지면 재고가 있어도 품절**이다.

⚠️ **정합은 반드시 `raw_reserved_quantity` 기준으로 한다.** 일반 컬럼만 고치면 두 가지가 동시에 일어난다:
화면은 그대로 품절이고, 그러면서 **다음 실행 때 `컬럼 == 살아있는 예약` 이라 드리프트로 잡히지도 않는다** —
즉 스스로를 은폐한다. `psql` 로 `reserved_quantity` 만 보고 "정상" 이라 판단하면 안 되는 이유다.

```sql
-- 진짜 어긋남은 이렇게 본다 (raw 기준)
SELECT count(*) FROM inventory_level
WHERE deleted_at IS NULL AND (raw_reserved_quantity->>'value')::numeric <> reserved_quantity;
```
그래서 Ⓑ 는 `reserved − qty` 로 차감하지 않고 **살아있는 예약 합계로 덮어쓴다**. 차감식은 카운터가 이미
틀어져 있으면 그 틀어짐을 영구히 이어받지만, 덮어쓰기는 매번 원장이 정답이라 **과거 잔재까지 같이 낫는다.**

**2026-07-30 사고**: 예약 행은 지워졌는데 캐시가 안 내려간 칸이 **243칸 / 9,465개** 누적돼 있었다
(살아있는 예약 7개 vs 캐시 합계 9,472개). 그 탓에 **재고가 있는데 품절인 상품 47개 / 묻힌 재고 2,355개** —
`노몬드 아이패치 50개입`(stocked 187 / reserved 200 / available **−13**), `하이드로겔 아이패치 무지 고급형`(1,054개),
`롤리킹 펌제 1제2제`(179개) 등. 어긋남은 **전부 한 방향**(reserved 과다)이었고 **243칸 전부 예약 삭제 이력이 있는 칸**이라,
원인은 "예약 생성 경로" 가 아니라 "삭제 시 카운터 미차감" 으로 특정됐다. 덮어쓰기로 바꾼 뒤 전량 복구
(`available` 음수 61칸 → 0, revalidate 47건).

**2026-07-31 사고 (같은 증상, 다른 층)**: 07-31 04:30 에 Ⓑ 를 돌려 "856칸 재정합 완료" 를 받았는데도
화면은 그대로 품절이었다. 원인은 스크립트가 `reserved_quantity` **컬럼만** 쓰고 Medusa 가 읽는
`raw_reserved_quantity` 를 안 고친 것 — `화이트 캐릭터 땅콩 브러쉬` 가 컬럼 0 / raw **390** / stocked 140 →
store API `inventory_quantity` **−250**. live 전체로 **856칸 / 유령 13,665개**, 그중 재고가 있는데 품절인
칸 **105개**. 스크립트를 raw 기준으로 고쳐 재실행 + 캐시 무효화로 전량 복구했다.
**"재정합 완료" 로그는 복구의 증거가 아니다** — store API 값으로 확인해야 한다.

**"재고 있는데 품절" 신고를 받으면 이 카운터를 1번으로 의심한다** — Ⓐ·매칭·플래그를 다 파보기 전에 여기다.
Ⓑ dry-run 이 한 줄로 알려준다:

```
🧮 reserved 카운터 어긋남: 243칸 / 9465개 — 살아있는 예약 합계로 맞춥니다.   ← 0칸이면 정상
```

### ⚠️ 반영은 캐시 2겹 — 순서를 지켜야 한다 (Ⓑ 의 진짜 함정)

**Ⓑ 는 Medusa DB 직접 쓰기라 이벤트를 발행하지 않는다.** `recalc-sellable` 로도 안 풀린다 (Core 는 애초에
정상 판정 중이었다). 그리고 그 아래로 캐시가 **두 겹** 있다:

| 겹 | 무엇 | TTL | 어떻게 깨지나 |
|----|------|-----|---------------|
| 1 | **live Medusa 응답 캐시** (`@medusajs/caching-redis`, namespace `{medusa-cache}`, valkey 사이드카) | **1시간** (`@medusajs/caching` 기본값) | 태그 무효화는 **Medusa 이벤트로만** 돈다 → DB 직접 쓰기는 **안 깨진다** |
| 2 | 스토어프론트 fetch 캐시 (`product-{handle}` 태그) | 1시간 | `/api/revalidate` |

**순서가 반대면 헛수고다.** 1겹이 stale 한 상태에서 2겹을 무효화하면, 스토어프론트가 stale 값을 **다시 받아가
캐시에 새로 굳는다.** 2026-07-30 이 실수를 했다: DB 를 187/0 으로 고치고 revalidate 47건을 때렸는데
store API 가 `inventory_quantity −14` / `allow_backorder true`(둘 다 옛 값)를 계속 줘서 화면이 그대로였다.
쿼리 문자열을 바꿔도 같은 값이 나오면 **1겹 캐시**다 (admin API 는 캐시를 안 타므로 admin 과 store 응답이
다르면 확정).

```bash
# 1겹이 stale 한지 확인 — admin(진실) vs store(캐시) 대조
K=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^MedusaApiKey=//p')
curl -s -u "$K:" https://medusa.almondyoung.com/admin/inventory-items/<iitem_id>/location-levels   # DB 값
PK=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^MedusaPublishableKey=//p')
curl -s -H "x-publishable-api-key: $PK" -G https://medusa.almondyoung.com/store/products \
  --data-urlencode "handle=<handle>" --data-urlencode "fields=*variants,+variants.inventory_quantity"
```

**깨는 방법 세 가지:**

- **(a) 그냥 기다린다 — TTL 최대 1시간.** 리스크 0. 급하지 않으면 이게 정답이다.
- **(b) ★ 캐시 태그를 직접 턴다 — `POST /admin/clear-cache`.** 재고 드리프트엔 이게 제일 확실하다.

  ⚠️ **`productIds` / `clearList` 로는 안 풀린다.** `inventory_quantity` 는 상품 응답 캐시가 아니라
  `getVariantAvailability` 가 **따로** 캐싱한다 (`@medusajs/utils` 의 `product_variant_inventory_items`
  + `inventory.location_levels.*` 조회, `cache: { enable: true }`). 태그가 재고 엔티티 쪽에 달리므로
  아래 3개를 줘야 한다. 와일드카드라 **한 번에 전 상품이 풀린다** (2026-07-31 실측).

  ```bash
  curl -s -u "$K:" -X POST https://medusa.almondyoung.com/admin/clear-cache \
    -H 'content-type: application/json' \
    -d '{"tags":["InventoryLevel:list:*","InventoryItem:list:*","ProductVariantInventoryItem:list:*"]}'
  ```

- **(c) Medusa 이벤트를 유발한다** — admin API 로 그 재고칸에 **같은 값**을 다시 써서 무효화를 태운다.
  (live 쓰기라 승인 필요. `reserved` 는 건드리지 않고 `stocked_quantity` 만 동일값으로 PUT)

  ```bash
  curl -s -u "$K:" -X POST \
    https://medusa.almondyoung.com/admin/inventory-items/<iitem_id>/location-levels/<sloc_id> \
    -H 'Content-Type: application/json' -d '{"stocked_quantity":<현재값과 동일>}'
  ```

**그 다음에** 2겹(스토어프론트)을 무효화한다 — 복구된 handle 만 골라 때린다:

```bash
S=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^StorefrontRevalidateSecret=//p')
while IFS=$'\t' read -r h _; do
  curl -s -o /dev/null -w "%{http_code} $h\n" -X POST https://almondyoung.com/api/revalidate \
    -H 'content-type: application/json' -H "x-revalidate-secret: $S" -d "{\"handle\":\"$h\"}"
done < handles.tsv
```

⚠️ **최종 확인은 브라우저(시크릿 창)로 한다.** SSR HTML 의 CTA 는 항상 "옵션을 선택해주세요"(disabled) 라
`curl | grep 품절` 로는 판정이 안 된다 (②-C 의 같은 경고 참조).

복구 대상 handle 목록은 **--apply 전에** 뽑아야 한다 (적용 후엔 조건이 사라져 못 찾는다):

```sql
-- DB_NAME=medusa. reserved 재정합으로 품절이 풀릴 상품
WITH live AS (
  SELECT inventory_item_id, location_id, SUM(quantity)::int AS q
  FROM reservation_item WHERE deleted_at IS NULL GROUP BY 1,2
)
-- ⚠️ reserved 는 raw_reserved_quantity 로 읽는다 (일반 컬럼은 사본이라 이미 0 일 수 있다)
SELECT DISTINCT p.handle, il.stocked_quantity,
       (il.raw_reserved_quantity->>'value')::numeric AS reserved, p.title
FROM inventory_level il
LEFT JOIN live ON live.inventory_item_id = il.inventory_item_id AND live.location_id = il.location_id
JOIN product_variant_inventory_item pvii
  ON pvii.inventory_item_id = il.inventory_item_id AND pvii.deleted_at IS NULL
JOIN product_variant v ON v.id = pvii.variant_id AND v.deleted_at IS NULL
JOIN product p ON p.id = v.product_id AND p.deleted_at IS NULL
WHERE il.deleted_at IS NULL
  AND (il.raw_reserved_quantity->>'value')::numeric > COALESCE(live.q, 0)
  AND il.stocked_quantity > 0
  AND il.stocked_quantity - (il.raw_reserved_quantity->>'value')::numeric <= 0
ORDER BY il.stocked_quantity DESC;
```

### ⚠️ 이건 증상 치료다 — 그래도 WMS 전까지는 이게 정답

예약이 쌓이는 건 WMS 미연동 기간의 구조적 부산물이다. **매일 Ⓑ 를 돌리면 실제로 사라진다** (스냅샷 시각
이전 예약 삭제 + 카운터 재정합). WMS 가 붙으면 이 파이프라인 자체가 없어지므로, 여기에 코드를 더 붙이지 않는다.

**❌ fulfillment 를 만들어 푸는 건 오답이다.** Ⓐ `sync-stock` 이 `stocked` 를 **"현재재고 − 미발송주문수"** 로
맞추므로 미발송 주문분은 **이미 `stocked` 에서 빠져 있다.** 거기에

- 예약(reservation) 이 같은 분량을 또 뺀다 → **이중 차감** (매일 Ⓑ 로 걷어내는 게 이것)
- fulfillment 까지 만들면 `stocked` 를 한 번 더 깎는다 → **삼중 차감**

예약의 유일한 정당한 역할은 **주문 ~ 다음 `sync-stock` 사이의 oversell 홀드**다. 그래서 스냅샷 이후 예약은
남겨두고 이전 것만 지운다 — Ⓑ 의 `--before` 가 정확히 그 경계다.

## Ⓔ 선반 위치 (재고 동기화 때마다, Ⓐ 다음) — `scripts/sellmate/load-shelf-positions.ts`

core 재고는 셀메이트 동기화로 전부 **입고기본존(`RECEIVING_DEFAULT`)** 한 로케이션에 들어 있다(Ⓐ 가 수량만 맞춘다).
그래서 한진 송장 품목 줄은 배정 로케이션이 시스템 로케이션이면 **셀메이트 `상품위치`(`sku_shelf_positions`)** 를 대신 찍는다
(`apps/core/src/modules/fulfillment/waybill/label/label-items.ts` 의 `labelLocationCode`). 이 표를 채우는 게 Ⓔ 다.

CSV 는 Ⓐ 와 같은 셀메이트 재고 목록(`stk_stockList_*.csv`)이고 **`상품위치` 열이 들어 있어야 한다.** `="T-01-20"` 엑셀 수식 꼴은
파서가 벗긴다. 앞뒤 공백 제거 + 대문자화, 위치가 빈 행은 건너뛴다. `sku_id` 기준 upsert 라 같은 파일을 다시 돌려도 안전하다.

```bash
DRY_RUN=1 bash scripts/sellmate/run.sh live load-shelf-positions <csv>   # 위치 있는 SKU 수 · 매칭 안 된 코드 수
bash scripts/sellmate/run.sh live load-shelf-positions <csv>
```

- **Ⓐ 다음에 돌린다** — 신규 SKU 는 `import-products` 가 만들어야 매칭된다.
- 위치가 빈 행은 기존 값을 지우지 않는다. 셀메이트에서 위치를 지운 상품은 core 에 옛 위치가 남으니, 이상하면 그 SKU 를 직접 본다.
- 송장은 인쇄할 때마다 다시 그리므로, 적재 뒤 **송장 인쇄를 다시 누르면** 새 위치로 나온다(이미 뽑은 송장은 "송장이 바뀌었어요" 로 재출력 대상이 된다).

## Ⓕ 로케이션 마스터 (재고 동기화 때마다, Ⓔ 다음) — `scripts/sellmate/build-location-master.ts`

Ⓔ 가 `sku_shelf_positions` 를 갱신한 뒤, 그 선반 코드로 판매 창고의 열·랙·칸을 만든다(#1235). 셀메이트에서 상품 위치를
기존 칸으로 고친 경우는 Ⓔ 만으로 로케이션에 이어진다. **랙 끝 번호를 넘는 새 칸**(예: 33번까지 있던 랙에 `A-06-35`)이나 새 랙·열이
들어온 경우에만 Ⓕ 가 무언가를 만든다. 늘리기만 하고 지우지 않으며 다시 돌려도 안전하다.

```bash
bash scripts/sellmate/run.sh live build-location-master            # dry-run — 만들어 보고 되돌림
bash scripts/sellmate/run.sh live build-location-master --apply    # dry-run 에 생성·늘림이 있을 때만
```

- **Ⓔ 다음에 돌린다** — Ⓔ 가 넣은 선반 코드를 읽는다.
- dry-run 마지막의 `열 생성 0 · 랙 생성 0 · 칸 생성 0` 이고 `랙 늘림` 줄이 없으면 `--apply` 는 건너뛴다.
- `❓ 사람이 정할 예외` 는 만들지 않는다. 규칙(`열-랙-칸`)에 맞지 않는 셀메이트 위치 텍스트라 사람이 셀메이트에서 고쳐야 한다(#1330). 고치면 다음 동기화의 Ⓔ → Ⓕ 로 자동 반영된다.
- `🔗 선반 위치가 로케이션으로 이어지는 SKU` 비율이 지난번보다 떨어졌으면 새 예외가 생긴 것이니 예외 목록을 본다.

## Ⓐ 재고 동기화 (일일) — `import-products` → `sync-stock` → `recalc-sellable`

물류팀이 셀메이트를 계속 쓰는 동안, **셀메이트 재고량을 WMS 로 강제 동기화하고 변동분 이벤트를 재발행**하는 경로.
이게 있어야 스토어프론트 품절 처리가 현실적으로 돌아간다. 적어도 하루 1회, 주문수집과 같이 돌린다.

> ⚠️ **②③(입고예정) 보다 먼저 돌려야 한다.** ②가 바코드로 `sku_barcodes` 를 조회하는데, 신규 SKU 는 `import-products` 가 만들어야 존재한다.

```bash
# A-1. 신규 SKU/그룹/바코드 등록 (재고는 안 건드림, code 기준 upsert)
DRY_RUN=1 bash scripts/sellmate/run.sh live import-products <csv>
bash scripts/sellmate/run.sh live import-products <csv>

# A-2. 현재고를 셀메이트 값에 맞춤 (delta 만큼 ADJUST_UP/DOWN)
DRY_RUN=1 bash scripts/sellmate/run.sh live sync-stock <csv>
bash scripts/sellmate/run.sh live sync-stock <csv>

# A-3. ★ 이벤트 발행 — 이걸 빼먹으면 스토어프론트가 stale 하다
bash scripts/sellmate/run.sh live recalc-sellable .
```

- **A-2 는 이벤트를 발행하지 않는다.** `stock_events`/`stock_ledgers` 를 raw SQL 로 직접 쓰기 때문에 outbox 를 안 탄다. DB 트리거·CDC 도 없다. 그래서 A-3 이 필수다.
- A-2 는 매칭된 SKU 재고가 바뀌면 경고 후 **exit 2** 로 끝난다 — A-3 을 빼먹지 못하게 하는 장치다. (매칭 전 단계라 무시해도 되면 `SKIP_SELLABLE_CHECK=1`)
- A-3 이 발행하는 `ProductSellableQuantityChanged` 가 **품절 반영의 유일한 경로**다: `channel-adapter` 의 `ProductSellableQuantityConsumer` → `inbox_events` → `InboxWorkerService` → Medusa. (`StockReceived`/`StockAdjusted` 등은 Kafka 로 나가지만 컨슈머가 없다.)
- 멱등: A-1 은 code 기준 upsert, A-2 는 delta=0 이면 no-op, A-3 은 프로젝션이 이전과 같으면 publish 스킵. 같은 파일을 여러 번 돌려도 안전하다.
- A-2 는 단일 트랜잭션 + advisory lock + `FOR UPDATE` 라 부분 반영이 없다.

### ⚠️ A-3 가 "컬럼 없음" 으로 깨질 때 — 미배포 스키마를 로컬이 들고 있는 경우

A-3 는 프로덕션 서비스 코드(`ProductSellableQuantityService`)를 **워킹트리에서 그대로 임포트**한다.
그래서 **로컬에 아직 배포 안 된 스키마 변경이 있으면 A-3 만 깨진다** (A-1/A-2 는 raw SQL 이라 멀쩡하다):

```
❌ 실패: Failed query: select "variant_id", "availability_override", "coming_soon_date" from "sales_variant_policies"
```

**우회는 워크트리다 — live 스키마를 건드리지 말 것.** 배포된 브랜치를 별도 디렉터리에 체크아웃하면
미배포 코드가 없으니 그대로 돈다. 작업 파일도 안 건드린다 (2026-08-04 실제 사용):

```bash
WT=/tmp/wt-develop
git worktree add $WT origin/develop --detach
ln -s "$(pwd)/node_modules" $WT/node_modules      # tsx 실행에 필요
bash $WT/scripts/sellmate/run.sh live recalc-sellable .
rm -f $WT/node_modules && git worktree remove --force $WT   # ★ 심링크 먼저 지울 것
```

⚠️ 스키마 파일에서 해당 컬럼만 주석 처리하는 우회는 **안 통한다.** 서비스 코드 20여 곳이 그 필드를
참조해 drizzle `select` 에 `undefined` 가 들어가고 `Cannot convert undefined or null to object` 로 터진다.

### ⚠️ `npm run db:migrate` 는 core 를 live 에 적용하지 못한다

`apps/core/drizzle.config.ts:4` 가 `config({ path: './apps/core/.env' })` 로 로컬 `.env` 를 읽는데,
그 `DATABASE_URL` 이 `localhost:5432/core`(도커)다. 러너(`scripts/seeding/phases/02-schema-sync.ts`)가
live URL 을 주입해도 **이게 이겨서 도커에 적용된다.** 로그는 멀쩡히 `✓ migrations applied successfully` 를
찍으므로 **성공 로그가 증거가 안 된다** (2026-08-04 실제로 당함 — live 는 그대로였고 도커에만 컬럼이 생겼다).

core 만 이 구조다. 다른 서비스는 러너 URL 이 먹혀 로그에 live 주소가 찍힌다. **core 섹션에만
`DATABASE_URL …` 로그가 없으면 그게 신호다.** 적용 여부는 로그가 아니라 live 에서 직접 확인한다:

```sql
SELECT table_name FROM information_schema.columns WHERE column_name = '<새컬럼>';
```

### ⚠️ 마이그레이션 타임스탬프가 역전되면 영영 건너뛴다

drizzle migrator 는 `__drizzle_migrations` 의 **마지막 `created_at` 보다 큰** journal 항목만 적용한다.
브랜치가 뒤처진 채로 마이그레이션을 만들면 이런 일이 생긴다 (2026-08-04):

```
live 최대 created_at : 1785758299750  (origin/develop 의 20260803115819_remove-product-import-tables)
내 마이그레이션 when : 1785746018341  (20260803083338_add-coming-soon-flag)  ← 3시간 과거
→ migrate 는 "이미 지난 것" 으로 보고 skip. 몇 번을 돌려도 신규 0건.
```

`git pull` 만으로는 안 풀린다 — 순서는 그대로다. **마이그레이션을 지우고 최신 타임스탬프로 재생성**하거나,
SQL 을 직접 적용하고 `__drizzle_migrations` 에 이력을 넣어야 한다. 애초에 **마이그레이션 만들기 전에
`git pull` 부터** 하는 게 예방책이다.

### ⚠️ A-3 는 배치로 돈다 — 한 트랜잭션에 몰지 말 것

`ProductSellableQuantityService.recalculateAndPublishForVariants()` 는 **넘긴 목록 전체를 트랜잭션 하나로** 처리한다 (`dbService.run` 이 루프를 통째로 감쌈). 원래 이벤트 하나당 variant 몇 개를 다루는 함수라, 수만 개를 그대로 넘기면:

- 끝까지 가야 커밋 → 중간에 끊기면 **전부 롤백**
- 진행률이 밖에서 안 보임 (`product_sellable_quantity_projections` 가 그대로)
- live 에 장시간 트랜잭션 → vacuum·DDL 이 막히고 `idle in transaction` 이 쌓임

그래서 `recalc-sellable.ts` 가 `RECALC_CHUNK`(기본 200) 단위로 잘라 넘긴다. 배치마다 독립 트랜잭션이라 끊겨도 그때까지는 남고, 진행률·처리속도·남은시간이 찍힌다. **이 배치 구조를 되돌리지 말 것.**

특정 건만 다시 계산하려면 `VARIANT_IDS` 로 지정한다 (복구용):

```bash
VARIANT_IDS="uuid1,uuid2" npx tsx scripts/sellmate/recalc-sellable.ts
```

실측(2026-07-21 live): 초당 약 5.6건, 19,000건에 약 1시간.

### ⚠️ `SINCE_HOURS` 함정

A-3 은 최근 `sellmate-sync` stock_events 를 훑어 대상 variant 를 찾는데, **기본 조회 범위가 24시간**이다.
하루 간격을 지키면 맞지만 **주말·휴일로 하루라도 건너뛰면 그 사이 재고변동이 통째로 누락**된다. 중복 실행은 무해하므로 넉넉히 주는 편이 안전하다:

```bash
SINCE_HOURS=72 bash scripts/sellmate/run.sh live recalc-sellable .
```

재고가 아예 어긋나기 시작하면 A-2 를 다시 돌리면 delta 가 다시 잡히므로 복구된다.

### 발행 검증

A-3 이후 outbox 가 실제로 비워졌는지 확인한다 (core DB):

```sql
SELECT status, count(*) FROM event.outbox_events
WHERE event_type = 'ProductSellableQuantityChanged'
  AND created_at >= now() - make_interval(mins => 60)
GROUP BY status;

SELECT count(*) FROM event.outbox_events WHERE status = 'failed';  -- 0 이어야 정상
```

`published` 만 있고 `failed` 0 이면 Kafka 까지 나간 것이다. `pending` 이 안 줄면 live core 앱의 outbox 디스패처를 확인한다.

## Ⓒ 상자 종결 (일일, Ⓐ 직후) — `scripts/sellmate/close-shipped-shipments.ts`

셀메이트로 출고가 끝났는데 core 에 **열린 채 남은 상자(shipment)** 를 닫고, 거기 붙들린 확정 예약을 푼다.
Ⓑ 가 Medusa 쪽 유령 예약이라면 이건 **core 쪽 같은 병**이다. 둘 다 원인은 하나 — 실물 출고를
셀메이트에서 하니 WMS 출고 파이프라인이 돌지 않는다.

```bash
DRY_RUN=1 bash scripts/sellmate/run.sh live close-shipped-shipments .
bash scripts/sellmate/run.sh live close-shipped-shipments .

# ★ 이어서 반드시 — 안 하면 스토어프론트는 그대로 품절이다
VARIANT_IDS=$(paste -sd, apps/core/tmp/closeout-variant-ids.txt) \
  bash scripts/sellmate/run.sh live recalc-sellable .
```

**왜 쌓이나**: `scripts/ops/cellmate-local/mark-core-shipped.js` 가 `sales_orders` / `fulfillment_orders` /
`fulfillment_order_items` 만 `shipped` 로 올리고 **`shipments` / `shipment_lines` 는 안 건드린다.**
core 에서 `SHIPMENT_LINE` 예약이 풀리는 경로는 출고 확정(`consumeForDispatch`)뿐인데 그게 영영 안 온다.
`stock_summary_view.available_qty = on_hand − confirmed 예약` 이 음수가 되고, 판매가능수량은
창고별로 0 으로 잘려(`GREATEST(available,0)`) 합계 0 → **실재고가 있는 상품이 품절로 나간다.**

**어드민에서 이렇게 보인다**: 재고조정 창의 "현재 수량" 은 `on_hand + defective + in_transfer` 라
예약을 빼지 않는다. 그래서 **"재고 16개인데 판매 가능 수량 0 · 구성 SKU 재고 부족"** 이라는 모순된 화면이 된다.
두 숫자는 같은 SKU 의 서로 다른 지표다.

**순서가 중요하다 — 상자를 먼저 닫고 예약을 푼다.** 재고 배정은 draft 상자의 줄을 수요로 보고, 입력이 바뀌는
트랜잭션에서 맞춘다(예전의 10초 재시도 워커는 없어졌다). 예약만 풀고 상자를 draft 로 두면 그 SKU 의 다음 맞추기가
풀어준 재고를 같은 유령 줄에 도로 준다. 스크립트가 이 순서를 지킨다.
이 스크립트는 예약을 직접 풀 뿐 맞추지 않는다 — 풀린 재고를 기다리던 주문이 받게 **이어서 Ⓖ 재고 배정 맞추기**를 돌린다.

**`mark-core-shipped` 를 돌렸으면 바로 Ⓒ.** `mark-core-shipped.sql.js` 는 출고주문 항목의 `shipped_qty` 를 채우고 상자는
draft 로 둔다 — Ⓒ 가 닫기 전까지 그 출고주문은 불변식(ACTIVE_LINE_QUANTITY)이 깨진 채다. 그 사이 맞추기가 그 draft 줄의
배정을 바꾸려 하면 409 `FULFILLMENT_INVARIANT_VIOLATION` 으로 실패하고, 그 SKU 의 입고·차감·새 주문 열기가 통째로 막힌다
(core 로그에 «재고 배정 맞추기: 상자 …» 줄이 남는다). 그래서 순서는 **`mark-core-shipped` → 바로 Ⓒ → Ⓖ** 다. 맞추기 앞에 Ⓒ.

**무엇을 남기나**: 한 상자에 걸린 FO 가 **전부** terminal(shipped/completed/canceled)일 때만 닫는다.
합배송으로 진행 중 FO 가 하나라도 섞여 있으면 살아있는 출고 지시라 건드리지 않는다.
단, FO 가 `created`/`ready`/`partially_reserved` 에 멈춰 있어도 **그 판매주문이 이미
`shipped`/`delivered`/`cancelled`** 면 terminal 로 본다. `mark-core-shipped.js` 가 판매주문만 올리고 FO 를
못 올린 경우다 (2026-10-08 실측: 이 조건으로만 잡히는 상자 229개 / 예약 4,676개, 7/16~10/01 주문.
유키반 3511 이 실재고 38 · 예약 42 로 품절이던 원인).
진행 중 FO 의 예약도 그대로 둔다 — 그게 예약의 정당한 역할(주문 ~ 다음 `sync-stock` 사이의 oversell 홀드)이다.

**멱등**: 대상이 없으면 `종결 대상 상자 0개` 로 끝난다. 하루에 여러 번 돌려도 안전하다.

### 감시 지표 — 이 숫자가 늘면 Ⓒ 가 안 돌고 있다

```sql
-- core: 실재고가 있는데 예약에 막힌 SKU. Ⓒ 직후엔 "진행 중 주문이 잡은 정상분" 만 남는다
SELECT count(*) AS 막힌_SKU, coalesce(sum(v.on_hand_qty),0) AS 묶인_실재고
  FROM stock_summary_view v
  JOIN warehouses w ON w.id = v.warehouse_id AND w.is_sellable
 WHERE v.on_hand_qty > 0 AND v.available_qty <= 0;
```

2026-09-09 최초 정리 시점: 상자 1,264개 / 예약 2,303행(10,130개) 적체 → 막힌 SKU **164종 2,149개**.
정리 후 9종 51개(전부 진행 중 주문). 8/24 부터 2주간 쌓인 양이다.

### ⚠️ 근인은 아직 남아 있다

Ⓒ 는 **매일 치우는 것**이지 원인을 없애는 게 아니다. 근인을 없애려면
`mark-core-shipped.js` 가 출고 반영할 때 상자도 함께 닫아야 한다. 그 전까지는 Ⓒ 를 빼먹으면
그날 출고분만큼 다시 쌓인다 (2026-09-09 실측: 정리 몇 시간 뒤 이미 상자 5개 / 예약 30행 재적체).

## Ⓖ 재고 배정 맞추기 (일일, Ⓒ 다음) — `scripts/ops/settle-stock-allocation.ts`

재고 배정(어느 주문의 상자가 재고를 쥐는가)은 앱의 명령이 입력(재고·주문·순위)이 바뀌는 트랜잭션 안에서 맞춘다.
주기적으로 다시 잡는 워커는 없다. 그런데 Ⓐ `sync-stock`·Ⓒ `close-shipped-shipments`·`handover-stock-addback`·
`retire-conflict-skus`·저녁 맞추기 `apply` 는 원장·예약을 raw SQL 로 직접 써서 **맞추지 않는다** — 그대로 두면 기다리던
주문이 늘어난(풀린) 재고를 받지 못하고, 판매 가능 수량이 그만큼 높게 나간다. **그래서 이 스크립트들을 돌린 뒤에는
맞추기 명령을 돌린다.** 그 스크립트들의 끝 안내에 «👉 다음: 재고 배정 맞추기» 줄이 찍힌다.

```bash
bash scripts/sellmate/run.sh live ../ops/settle-stock-allocation            # 🔍 dry-run — 판정 요약만(쓰지 않음)
bash scripts/sellmate/run.sh live ../ops/settle-stock-allocation --apply    # ✅ 키마다 맞추고 다시 판정
```

- `run.sh` 가 `DATABASE_URL` 을 넣는다(스크립트 머리 주석의 `DATABASE_URL=… npx tsx scripts/ops/settle-stock-allocation.ts` 와 같다).
  테넌트마다 core DB 가 따로다 — DB 마다 한 번.
- 작업에 들어간 상자(출고 지시 뒤)의 예약은 움직이지 않는다. 멱등 — 다시 돌리면 실패한 키·그 사이 생긴 차이만 움직인다.
- 실패한 키가 있거나 끝 판정(«다른 줄»·«떠돌이 예약»)이 0 이 아니면 exit 1 — 다시 `--apply`.
- **Ⓒ 다음에 돌린다.** 실패 꼬리표에 `FULFILLMENT_INVARIANT_VIOLATION` 이 있으면 출고주문 불변식이 깨진 상자가 그 키를
  막은 것이다(위 Ⓒ «`mark-core-shipped` 를 돌렸으면 바로 Ⓒ») — `close-shipped-shipments` 를 먼저 돌리고 다시.

## ① 입고예정 적재 — 폐지 (#1240)

`load-inbound-from-csv.ts` 는 지웠다. 입고예정일의 원천은 이제 **선적**(중국 물량, #1240)과 **발주 라인**(국내, #1335)이다.
셀메이트 CSV 가 남긴 거울 발주(`audit_notes` = `sellmate-csv-inbound …`)의 열린 라인은 배포 뒤 한 번
`scripts/ops/close-sellmate-csv-inbound.ts`(dry-run 먼저, `--apply`)로 닫는다. 열린 선적이 있는 테넌트 core DB 마다 한 번 돈다(1부 CSV 라인 닫기는 테넌트 1 에만 대상이 있다).

## ② SKU 매칭 — `apps/channel-adapter/scripts/match-sku-to-variant.ts`

셀메이트 sku 를 Medusa 판매 variant 에 "SKU 구성 매칭"(admin 의 그것과 동일하게 3테이블) 으로 연결.

**매칭이 왜 중요한가**: 매칭이 안 붙은 variant 는 `manage_inventory=false` 로 남아 **재고와 무관하게 무한정 팔린다** (`NON_STOCK_GATED_REASONS` 의 `MATCHING_MISSING`). 품절 처리가 도는 유일한 조건이 매칭이다.

### 매칭 규칙

둘 다 **카페코드로 후보를 먼저 좁힌 뒤** 판정한다. 전역 상품명 매칭은 하지 않는다 — 다른 상품끼리 옵션명이 겹치면 멀쩡한 상품이 품절돼 버린다.

| 규칙  | 조건                                                                          | 비고                          |
| ----- | ----------------------------------------------------------------------------- | ----------------------------- |
| **C** | 셀메이트 `옵션코드` == Medusa `variant.title` (`ON01043` 형식)                | **가장 정확. 이름을 안 본다** |
| **A** | 카페코드 하나에 셀메이트 옵션 1개 **&** Medusa variant 1개                    | 옵션 모호성 0                 |
| **B** | 카페코드에 여러 개가 걸릴 때, **옵션명이 양쪽에서 각각 유일하게** 하나씩 대응 | 옵션 상품 대부분이 여기       |

**규칙 C (옵션코드)** — CSV 다운로드 시 `옵션코드` 컬럼을 포함시켜야 쓸 수 있다 (셀메이트 엑셀 양식 설정에서 추가). 2026-07-21 기준 카페코드 교차검증에서 **불일치 0건**. 다만 Medusa 27,068 variant 중 `ON*` title 을 가진 건 **501개뿐**이라 만능 키가 아니라 래쉬 계열 전용 다리다. 있으면 최우선으로 쓰고, 없으면 A/B 로 내려간다.

- B 에서 비교하는 Medusa 옵션명은 `variant.title`(=`ON00804` 같은 내부코드) 이 **아니라** `product_option_value` 조합(예 `J / 0.10 / 7mm`) 이다. 셀메이트 `옵션명` 과 대조된다.
- 셀메이트 `단일상품`/`단일옵션`/`없음` ↔ Medusa **`기본 옵션값`**. (`variant.title` 은 `기본 품목` 이지만 B 가 비교하는 `option_value` 는 `기본 옵션값` 이다 — 헷갈리기 쉽다.)

**B 의 옵션명 정규화 — 여기까지만 한다:**

| 정규화                  | 예                                | 근거                                                                                                        |
| ----------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 구분자 `,` `/` 공백     | `골드,소형` ↔ `골드 / 소형`       | 같은 값을 다르게 이었을 뿐                                                                                  |
| 토큰 순서 무시          | `0.20,13mm` ↔ `13mm / 0.20`       | 〃                                                                                                          |
| 한자·깨진문자(`?`) 제거 | `핑크 粉色` ↔ `핑크`              | 셀메이트가 중국 공급처 원문을 병기. CP949 로 내보내며 `?` 로 깨진다 (셀메이트에 UTF-8 내보내기 옵션은 없다) |
| **`컬` 접미 제거**      | `J,0.15,9mm` ↔ `J컬 / 9mm / 0.15` | 래쉬 도메인에서 `J` = `J컬` (같은 컬 종류)                                                                  |

**하지 않는 정규화** — `0.15mm`→`0.15`, `대형`→`대` 같은 단위·축약 제거는 안 한다. `8mm`↔`8` 오매칭이 곧 잘못된 품절이라 이득 대비 위험이 크다.

⚠️ **한자 제거 정규식은 코드포인트 escape 로만 쓸 것.** 리터럴로 `豈-﫿` 를 쓰면 겉보기가 똑같은 **U+8C48**(일반 한자)이 섞여 범위가 `U+8C48–U+FAFF` 가 되고, **한글 전체(U+AC00–U+D7A3)를 삼킨다**. 2026-07-21 이 버그로 `밍크 C/0.15/12mm` 가 `C / 0.15 / 12mm` 와 매칭되는 걸 측정 단계에서 잡았다 (적용 전이라 피해 없음). 정규화 함수에는 **한글 보존 / 한자 제거 assert 를 반드시 남긴다.**

- 한 variant 에 셀메이트 SKU 가 둘 이상 걸리면 **양쪽 다 버린다**. 어느 쪽이 맞는지 알 수 없는데 재고를 잘못 붙이면 되돌리기 비싸다.
- Medusa variant 1개인데 셀메이트 옵션이 여러 개인 카페코드도 이 규칙에 걸려 제외된다 (2026-07-21 기준 약 1,500건). 수동 매칭 대상.

```bash
CORE_DB_URL=...core MEDUSA_DB_URL=...medusa \
  npx ts-node -r tsconfig-paths/register apps/channel-adapter/scripts/match-sku-to-variant.ts <csv> \
    [--rule A|B|AB] [--limit N] [--report out.csv] [--apply]
```

- 기본 dry-run(rollback), 기본 `--rule AB`.
- `--report out.csv` 로 대상 전체를 CSV 덤프 (rule/상품명/양쪽 옵션명/현재재고 포함). **apply 전에 재고 있는 행 위주로 눈으로 훑을 것** — 재고 0 은 틀려도 품절, 재고 있는 걸 잘못 붙이면 멀쩡한 상품이 죽는다.
- 권장 순서: `--rule A --apply` (리스크 0) → `--rule B --report` 로 검토 → `--rule B --limit 20 --apply` 검증 → `--rule B --apply`.
- 실행하면 매칭 건수와 함께 **"그중 재고 0 이하 N개가 품절 전환"** 을 찍는다. 이 숫자가 이번 실행의 실제 영향 규모다.
- 변경 테이블: `product_matchings`(strategy='variant', status='matched'), `product_variant_sku_links`(insert), `sales_variant_policies`(정책 upsert).
- ⚠️ **`pre_stock_sellable` 은 false 로 쓴다. 절대 true 로 되돌리지 말 것.** 계산기(`product-sellable-quantity.calculator.ts`) 순서가 `재고>0 → SELLABLE` / `preStockSellable → PRE_STOCK_SELLABLE(무한판매)` / `else → 품절` 이라, 이 값이 true 면 **재고 0 일 때만** 발동해서 정확히 품절시키려는 케이스를 무력화한다. `PRE_STOCK_SELLABLE` 은 `NON_STOCK_GATED_REASONS` 에 있어 Medusa `manage_inventory=false` 로 이어진다.
  - 2026-07-21 이전 버전은 매칭마다 `true` 를 박았다. 그래서 **매칭이 붙어 있는데도 품절이 안 걸리는** 상태가 17,420건 누적됐다. 선판매는 상품별로 사람이 admin 에서 켜는 것이지 매칭의 부수효과가 아니다.
- ⚠️ **후속 recalc(sellable)·Kafka 발행은 안 한다** — 매칭의 Medusa 재고 반영(품절/선판매)은 별도. 매칭 후 **Ⓐ A-3 `recalc-sellable` 을 넉넉한 `SINCE_HOURS` 로 다시 돌려야** 품절이 실제로 반영된다. 입고예정 표시(③)는 links 만으로 동작.
- 멱등: 이미 matched 는 pending 조회에서 자동 제외. 대량은 300건씩 배치 커밋(timeout 회피).
- **분석 전용**: `match-dryrun.ts` 는 매칭 가능 규모만 측정(쓰기 없음). 매칭률/미매칭 원인 확인용.

### ②-B ★ 매칭 직후 반드시: 한국상품 `pre_stock_sellable`(선판매) 적용

**이걸 빼먹으면 한국상품이 재고 0 인 순간 전부 품절된다.** 매칭 스크립트는 이 플래그를 켜지 않는다.

⚠️ **2026-08-06 정책 변경 — 한국상품은 "항상 판매" 가 아니라 "선판매" 로 건다.** 그 전엔
`always_sellable_zero_stock` 이었다. 계산기 동작(재고 0 → 무한판매)은 둘이 같고 바뀌는 건 **의미와 어드민 표시**다
— 국내는 조달이 빨라 "입고 전 선판매" 가 실제 상태에 맞다. 아래 명령·checklist 의 플래그를 그대로 쓸 것.

정책은 "**한국상품은 재고 0 이어도 계속 판매, 해외(중국 등)만 품절**" 이다. 국내는 조달이 빨라서다. 그런데 **한국/해외 구분은 셀메이트에만 있는 정보**라 Core 스키마에 없다 — 그래서 코드가 아니라 **이 런북의 절차**로 유지한다. CSV 를 받을 때마다 다시 걸어야 한다.

```bash
# 1) 셀메이트에서 CSV 를 두 벌 받는다 — 한국 / 한국·한국직배 제외(=해외)
#    (둘의 옵션정보일련번호는 겹치지 않고 합치면 전체가 된다)

# 2) 한국 CSV 로 플래그 ON (dry-run → apply). 옵션정보일련번호 → skus.code 조인은 스크립트가 한다.
bash scripts/sellmate/run.sh live set-sellable-policy <한국csv> --flag pre_stock_sellable --on
bash scripts/sellmate/run.sh live set-sellable-policy <한국csv> --flag pre_stock_sellable --on --apply \
  --out kr-variants.txt

# 3) ★ Medusa 반영 — 스크립트는 이벤트를 발행하지 않는다
VARIANT_IDS="$(paste -sd, kr-variants.txt)" bash scripts/sellmate/run.sh live recalc-sellable .
```

`set-sellable-policy.ts` 는 이 절차 전용이 아니라 **"CSV 로 고른 variant 의 판매정책 플래그를 바꾸는"** 범용
스크립트다 (`--flag pre_stock_sellable | always_sellable_zero_stock`, `--on|--off`). 예전엔 여기 임시 SQL
(temp table + `\copy`)이 적혀 있었는데, variant_id 목록을 손으로 뽑아야 해서 매번 틀렸다. 지금은 CSV 를 그대로 넣는다.

- `NAME_FILTER` / `KIND_FILTER` / `EXCLUDE_FILTER` (정규식) 로 CSV 안에서 대상을 좁힌다. CSV 를 미리 자를 필요 없다.
- dry-run 이 기본. `--apply` 로 커밋, `--out <file>` 로 variant 목록을 받아 그대로 `VARIANT_IDS` 에 넘긴다.
- `product_matchings` 와 `sales_variant_policies` **양쪽**을 함께 쓴다. 하나만 바꾸면 어드민 표시와 실제 판매동작이 갈라진다.
- 수동품절(`availability_override='manual_out_of_stock'`)이 걸린 건은 플래그를 켜도 계산기가 품절로 판정한다.
  스크립트가 몇 건인지 경고하며, 함께 풀려면 `--clear-manual-oos` / 반대로 걸려면 `--set-manual-oos`.
- **매칭 안 된 품목은 건드리지 않는다** — `MATCHING_PENDING` 이라 애초에 게이팅이 없어 이미 무제한 판매 중이다.
  dry-run 이 `[미매칭]` 으로 표시하는 게 정상이며, 이 숫자가 크면 정책 문제가 아니라 ② 매칭이 안 붙은 것이다.

계산기 순서상 `always_sellable_zero_stock` 이 `pre_stock_sellable` 보다 **먼저** 평가된다. 둘 다 무한판매로 가지만 의미가 다르다 — **"항상 판매"는 `always_sellable_zero_stock`, "입고 전 선판매"는 `pre_stock_sellable`.** 한국상품·해외예외(②-C) 둘 다 후자를 쓴다.

**옛 플래그가 켜진 한국상품은 그대로 둬도 판매동작은 같다** (계산기가 `always_` 를 먼저 보고 무한판매로 보냄). 어드민 표시까지 "선판매" 로 맞추려면 두 번 돌린다 — `--flag always_sellable_zero_stock --off` 후 `--flag pre_stock_sellable --on`. 순서를 반대로 하면 중간에 잠깐 품절로 보일 수 있다.

⚠️ **매칭이 두 플래그를 모두 false 로 덮어쓴다** (`match-sku-to-variant.ts`). 새로 매칭되는 순간 정책이 날아가므로 순서는 항상 **② 매칭 → ②-B 플래그 → Ⓐ A-3 recalc** 다. 이미 matched 인 건은 pending 조회에서 빠지므로 재실행해도 안 지워진다.

미매칭(`pending`) 상품은 `MATCHING_PENDING` 이라 어차피 비-게이팅이므로 플래그가 없어도 팔린다. **문제는 새로 매칭되는 순간**이다 — 그래서 매칭할 때마다 이 절차를 같이 돌린다.

### ②-C 해외상품 중 품절시키면 안 되는 예외 — `pre_stock_sellable`

②-B 의 "해외는 품절" 은 기본값이지 전부가 아니다. **주문받고 들여오는 해외 브랜드**가 있고, 이건 재고 0 이
정상 영업상태다. 쓰는 플래그는 ②-B(한국상품)와 같은 **`pre_stock_sellable`(선판매)** 이다 — 대상 CSV 만 다르다.

**마스트(MAST) 는 해외상품 전부가 선판매다** (2026-08-06 확정). 종류로 가리지 않는다 — 머신·파워서플라이·배터리뿐
아니라 부속류(RCA선/어댑터/부분품)도 포함이다. 2026-07-23 에 쓰던 `KIND_FILTER`/`EXCLUDE_FILTER` 는 더 이상 쓰지 않는다.

```bash
# 해외 CSV(한국·한국직배 제외본, ②-B 참조) 로 돌린다. 종류 필터 없음.
NAME_FILTER='마스트|MAST' \
  bash scripts/sellmate/run.sh live set-sellable-policy <해외 csv> --flag pre_stock_sellable --on
# … 확인 후 --apply --out mast-variants.txt, 이어서 recalc-sellable
```

**이미 선판매로 되어 있는 품목은 무시한다.** dry-run 이 `이미 ON` 으로 찍는 건 손댈 게 없다는 뜻이지
빠뜨린 게 아니다. 품절 상태로 보이더라도 플래그가 ON 이면 그대로 둔다 — 재고 0 인데 품절로 보이는 건
플래그 문제가 아니라 매칭/캐시/예약 쪽이고, 진단은 아래 ⚠️ 두 절을 따른다.

**이 예외 목록도 셀메이트에만 있는 정보라 Core 에 없다** — ②-B 와 같은 이유로 코드가 아니라 이 런북이 기억한다.
지금까지 적용한 예외:

| 브랜드/범위                       | 플래그               | 적용일     | 비고                                                                             |
| --------------------------------- | -------------------- | ---------- | -------------------------------------------------------------------------------- |
| 마스트(MAST) 머신·서플라이·배터리 | `pre_stock_sellable` | 2026-07-23 | 대상 77품목 중 **매칭된 7개만** 실제 적용 (나머지 70개는 미매칭이라 이미 판매중). 아래 행으로 범위 확대됨 |
| **마스트(MAST) 해외상품 전부** (부속류 포함) | `pre_stock_sellable` | 2026-08-06 | 종류 불문. 이미 ON 인 건 건드리지 않는다 |
| 앞치마(공급처 중국) 25상품 92품목 | `pre_stock_sellable` | 2026-08-04 | 주문제작. **92품목 전부 매칭**돼 있었고 88건은 이미 ON, 실제 변경 4건. Ⓐ-0 제외와 **세트로 간다** — 제외만 걸면 재고 0인 품목이 품절로 굳는다 |

⚠️ 그때 77품목 중 70개가 미매칭이었다. **"품절로 보인다" 는 신고를 받으면 플래그부터 의심하지 말 것** —
미매칭이면 Core 는 게이팅을 안 하므로 원인이 Medusa 쪽(`manage_inventory` 잔존 등)이다. dry-run 의
`[미매칭]` 카운트로 먼저 갈라본다.

### ②-C-1 해외 상품이면 "해외직구" 도 같이 켠다

**배송 상태가 해외직구인 상품은 어드민에서 `isOverseas`(해외직구 상품) 를 반드시 켠다.** 이걸 켜야
체크아웃에서 **개인통관고유부호 입력이 필수**가 된다 — 안 켜면 통관부호 없이 주문이 들어오고, 그 주문은
통관에서 막혀 출고가 안 된다. 판매정책 플래그(선판매/항상판매)와는 별개 설정이라 같이 챙기지 않으면 빠진다.

- 어드민 위치: 상품 상세 → **일반** 탭 (`apps/admin-web/src/features/mall/products-detail/components/general/index.tsx`)
- 여러 건은 상품 목록 → **일괄 정책 설정** (`features/mall/bulk/components/bulk-policy-modal`)
- 주문에 실린 값은 `shippingAddress.personalCustomsCode` 로 들어가고, 어드민 주문 목록·CS 조회·지역별 송장에 "통관부호" 로 노출된다
- 형식 검증: 영문 1자 + 숫자 12자 (`P123456789012`) — `web/almondyoung-storefront/src/domains/checkout/utils/customs.ts`

②-C 표의 예외 브랜드(해외 소싱)는 사실상 전부 이 대상이다. **선판매를 켰으면 `isOverseas` 도 켜져 있는지 확인할 것.**

### ⚠️ 재고가 있으면 두 플래그 다 안 먹는다

계산기(`product-sellable-quantity.calculator.ts:136`)는 `stockBoundQuantity > 0 → SELLABLE` 을
`alwaysSellableZeroStock`(`:147`)·`preStockSellable`(`:158`) **보다 먼저** 평가한다. 이름 그대로 두 플래그는
**재고 0 일 때만** 발동하는 장치다. 그러니 "이 브랜드는 무조건 안 품절되게" 를 플래그로 보장할 수 없다 —
재고가 1이라도 있으면 Medusa 재고 게이팅으로 넘어가고, 거기서 **예약(reserved)이 재고를 다 물고 있으면
`available=0` 이라 품절로 보인다.**

2026-07-23 "MAST 마스트 머신 무선 배터리"(`P0000EZZ000C`)가 정확히 이 케이스였다:
`stocked=1 / reserved=1 / available=0` + `allow_backorder=false`. Core 는 `SELLABLE 수량1` 로 정상 판정 중이었다.

게다가 이 상태는 **스스로 풀리지 않는다** — 선판매를 켜도 Medusa 로 발행되지 않는다 (이슈 #532).
`hasProductSellableQuantityProjectionChanged` 의 비교 항목에 `preStockSellable` 이 없어서, 재고 > 0 이면
`reason` 이 안 바뀌고 publish 가 스킵된다. 고쳐지기 전까지 우회는 Medusa Admin API 직접 쓰기다:

```bash
K=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^MedusaApiKey=//p')
# 인증은 Basic (curl -u "$K:"), x-medusa-access-token 헤더가 아니다
curl -s -u "$K:" -G https://medusa.almondyoung.com/admin/products \
  --data-urlencode "q=<상품명>" --data-urlencode "fields=id,title,*variants"     # id 확인
curl -s -u "$K:" -X POST https://medusa.almondyoung.com/admin/products/<prod_id>/variants/<variant_id> \
  -H 'Content-Type: application/json' -d '{"allow_backorder":true}'
```

**진단 순서** — dry-run 이 찍는 `Core판정` 이 1차 분기다.

| Core판정                   | 뜻                  | 다음                                                                                                                          |
| -------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `프로젝션없음`             | 아직 계산된 적 없음 | `recalc-sellable`                                                                                                             |
| `품절/MANUAL_OUT_OF_STOCK` | 수동품절            | `--clear-manual-oos`                                                                                                          |
| `품절/…` 그 외             | Core 가 품절로 판단 | 플래그·재고 확인                                                                                                              |
| **`판매가능/…`**           | **Core 는 정상**    | **원인은 하류** — **Ⓑ `reserved` 카운터** → inbox 지연 → Medusa `allow_backorder`/`available` → 스토어프론트 캐시 순으로 본다 |

**하류의 1번은 Ⓑ 다.** `available` 이 음수거나 `reserved` 가 살아있는 예약보다 크면 그 아래(inbox·캐시)를 볼
필요가 없다 — Ⓑ dry-run 한 방으로 갈린다 (`🧮 reserved 카운터 어긋남` 줄). 2026-07-30 노몬드 아이패치가
이 경로였다: Core 는 `판매가능`, Medusa `stocked 187 / reserved 200 / available −13`.

**하류 확인 3단**. Medusa 를 고쳐도 스토어프론트는 안 바뀐다 — 캐시를 따로 깨야 한다.

```bash
PK=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^MedusaPublishableKey=//p')
# ① Medusa store API 가 실제로 뭘 주는지 (캐시 무관 — 여기가 틀리면 스토어프론트 볼 필요 없음)
curl -s -H "x-publishable-api-key: $PK" -G https://medusa.almondyoung.com/store/products \
  --data-urlencode "handle=<handle>" --data-urlencode "fields=*variants,+variants.inventory_quantity"

# ② 재고가 예약에 물려 있는지 (available=0 이면 allow_backorder=false 일 때 품절)
K=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^MedusaApiKey=//p')
curl -s -u "$K:" https://medusa.almondyoung.com/admin/inventory-items/<iitem_id>/location-levels

# ③ 스토어프론트 캐시 무효화
S=$(cd deployments/lcnine/services && npx sst secret list --stage live | sed -n 's/^StorefrontRevalidateSecret=//p')
curl -s -X POST https://almondyoung.com/api/revalidate -H 'content-type: application/json' \
  -H "x-revalidate-secret: $S" -d '{"handle":"<handle>"}'
```

`handle` 은 스토어프론트 URL 의 UUID 다 (`/kr/products/<handle>`).

⚠️ **무효화했는데도 품절이 안 풀리면 `id` 로 조회하는 fetch 를 의심한다.**

`listProducts` 는 `queryParams.handle` 이 있을 때만 `product-{handle}` 태그를 붙인다(`toProductHandleTags`).
**`id` 로 조회하면 방문자별 태그(`products-{cache_id}`)만 남아 `/api/revalidate` 가 영영 못 깬다** — TTL(1시간)
만료까지 stale 이다. 2026-07-23 "MAST 마스트 머신 무선 배터리" 가 이 사고였다: `ProductActionsWrapper` 가
CTA 용 상품을 `id` 로 가져와서, Medusa 를 고치고 revalidate 를 5회 넘게 때려도 품절 버튼이 안 풀렸다.
(고침: handle 조회로 전환)

진단 신호 — 한 HTML 안에 같은 variant 의 `allow_backorder` 가 **true 와 false 로 동시에** 보인다:

```bash
curl -s "https://almondyoung.com/kr/products/<handle>" | grep -oE 'allow_backorder\\":(true|false)' | sort | uniq -c
```

태그 붙은 fetch 만 갱신되고 태그 없는 fetch 는 옛 값으로 남은 상태다. **CTA 를 그리는 쪽이 후자**면 화면은 품절이다.

⚠️ **`품절` 문자열 개수로 판단하지 말 것.** 렌더된 UI 가 아니라 next-intl 메시지 사전(`soldOut`, `soldOutToast` …)이
같이 실려 있어, 정상 판매중인 상품도 똑같이 8개가 잡힌다. 또 SSR HTML 의 CTA 는 항상 "옵션을 선택해주세요"
(disabled) 다 — 품절 판정은 hydration 후 클라이언트에서 일어나므로 **curl 로는 최종 화면을 알 수 없다.**
확인은 브라우저(시크릿 창)로 한다.

### 미매칭이 남는 이유

dry-run 이 찍는 `skip` 카운터로 원인이 갈린다:

| 사유                    | 뜻                                          | 대응                                              |
| ----------------------- | ------------------------------------------- | ------------------------------------------------- |
| `이미매칭`              | 정상. pending 아님                          | —                                                 |
| `옵션명_해소실패`       | 카페코드는 잡히나 옵션명이 양쪽에서 안 맞음 | 옵션명 정리 또는 admin 수동 매칭                  |
| `카페코드_medusa에없음` | 셀메이트에만 있는 상품 / Medusa 미등록      | 상품 등록 여부 확인                               |
| `sku_없음`              | 바코드가 `sku_barcodes` 에 없음             | **Ⓐ A-1 `import-products` 를 먼저 돌렸는지 확인** |

## Ⓓ 기한 지난 발주 종결 (③ 직전) — `scripts/ops/short-close-overdue-po-lines.ts`

예정일이 지났는데 미수령인 발주 라인을 **잔량 포기**(`closed_at`)로 닫는다.

**왜 쌓이나**: 실물 입고는 셀메이트에서 하고 core 발주 수령 경로(`POST …/receipts`)는 거의 안 쓴다.
그래서 라인이 `ordered` · `closed_at IS NULL` · `received_qty = 0` 인 채 영원히 남는다.
2026-09-15 live 첫 실행 때 **2,257라인 / 발주 152건 / 미수령 310,259개**, 전부 부분입고조차 없었다.

**일회용이 아니다.** 수령을 core 에 안 찍는 구조가 그대로면 지금 살아있는 미래 발주도 예정일이
지나는 대로 같은 상태가 된다. 주기적으로(월 1회 정도, ③ 돌리기 전에) 돌린다.

```bash
# dry-run (기본) — 대상 라인·발주·미수령 수량만 센다
bash scripts/sellmate/run.sh live tmp-runner scripts/ops/short-close-overdue-po-lines.ts

# 실제 종결. CLOSED_BY 는 감사 주체 uuid — 사람이 아니라 스크립트면 nil uuid 를 쓴다
# (closed_by 는 FK 도 없고 화면에 안 나온다. 경위는 closed_reason 에 남는다)
CLOSED_BY=00000000-0000-0000-0000-000000000000 \
  bash scripts/sellmate/run.sh live tmp-runner scripts/ops/short-close-overdue-po-lines.ts --apply
```

> `run.sh` 는 `scripts/sellmate/*.ts` 만 실행하므로 `DATABASE_URL` 을 물려줄 한 줄짜리 래퍼가 필요하다
> (`tmp-runner.ts` — `spawnSync('npx', ['tsx', ...process.argv.slice(2)])`). 쓰고 지운다.

- **취소가 아니라 잔량 포기다.** 취소(`cancelPurchaseOrder`)는 발주를 없던 일로 만들지만, 잔량 포기는
  발주와 라인을 남기고 "안 들어옴" 으로 닫는다 — 이력이 보존된다. 입고 이력이 하나라도 있는 발주는
  도메인이 취소를 거부하므로 어차피 이 경로여야 한다.
- 쓰기는 `PurchaseOrderReceivingManager.shortCloseLine` 과 같고, 헤더 파생은 도메인의
  `deriveHeaderStatus` 를 **그대로 import** 한다(규칙을 베끼지 않는다). 전량 종결된 발주 헤더는
  `received` 로 파생된다 — 받은 게 없어도 "더 받을 것이 없다" 가 도메인 정의다.
- 멱등: 조건이 전부 상태 기반이라 다시 돌리면 `대상 0건` 으로 끝난다.

### ⚠️ 잠근 뒤 조건을 **전부** 다시 걸어야 한다

대상 목록은 트랜잭션 **밖에서** 읽은 스냅샷이다. 잠근 다음 재검증에서 조건을 하나라도 빠뜨리면
그 조건이 바뀐 행을 잘못 닫는다. 실제로 두 번 걸렸다(둘 다 리뷰에서 잡힘, live 피해는 없었다):

| 빠뜨린 것 | 생기는 일 |
|-----------|-----------|
| 발주 상태 재확인 | 그 사이 취소된 발주의 라인을 닫고, 헤더 파생이 `cancelled` 를 덮어써 **취소된 발주가 되살아난다** |
| `expected_arrival` 재확인 | `PATCH …/lines/:skuId/expected-arrival` 로 예정일이 **미래로 밀린 라인까지 닫는다** |

그래서 잠근 직후 `isDerivationFrozen(status)` 로 취소 발주를 건너뛰고, UPDATE 의 WHERE 에
`status`·`closed_at`·`received_qty`·**`expected_arrival < CURRENT_DATE`** 를 전부 다시 건다.
**대상을 정의하는 조건을 재검증에서 빼면 재검증 자체가 무의미하다.**

## ③ 입고예정일 → Medusa — 폐지 (#1240)

`sync-restock-to-medusa.ts` 와 `inbound-run.sh` 의 `sync-restock` 단계는 지웠다. 이 스크립트는 발주 라인만 보는 SQL 로
`variant.metadata.inboundDate` 를 직접 쓰고 발주에 없는 variant 의 날짜를 지워서, 돌리면 선적 기반 날짜가 사라진다.
지금은 sellable 투영 → `ProductSellableQuantityChanged` 이벤트 → channel-adapter 소비자가 같은 메타데이터를 채운다.

## 반영이 늦을 때 — inbox 처리량과 동시성 (2026-07-22 실측)

A-3 이 이벤트를 발행해도 Medusa 에 실제로 반영하는 건 channel-adapter 의 `InboxWorkerService` 다.
여기에 큐가 밀리면 "스크립트는 다 돌았는데 스토어프론트는 그대로"인 상태가 며칠 간다.

**대기열 확인** (channel_adapter DB):

```sql
SELECT status, count(*), min(created_at) AS oldest
FROM inbox_events WHERE event_type='ProductSellableQuantityChanged' GROUP BY status;

-- 실제 처리 속도 (추정 말고 실측)
SELECT count(*) FROM inbox_events WHERE published_at >= now() - interval '5 minutes';
```

### ⚠️ 대량 상품등록과 겹치면 재고가 뒤로 밀린다 (2026-08-13)

상품 대량등록(`origin='bulk_import'`)이 있던 날 재고동기화를 돌리면 **재고 이벤트가 상품 발행을 굶긴다.**
워커의 claim 정렬(`inbox-worker.service.ts:267`)이

```sql
ORDER BY (bulkEventTypesSql OR bulkOriginsSql), created_at ASC
```

인데, `BULK_EVENT_TYPES = ['ProductSellableQuantityChanged']` 와 `BULK_ORIGINS = ['bulk_import']` 라
**재고 이벤트도 대량등록 상품 이벤트도 둘 다 `true`** 가 된다. 우선순위가 같아지면 남는 기준은
`created_at ASC` 뿐이라 **그냥 오래된 순**이고, 밤새 쌓인 재고 이벤트가 먼저 다 나가야 상품이 생긴다.

`ProductSellableQuantityChanged` 만 후순위일 거라고 읽으면 안 된다 — `bulk_import` 상품 이벤트도 같은 칸이다.

**증상**: 재고동기화 후 `Medusa product not found for … masterId=…` 가 대량으로 failed 에 쌓인다.
신규 등록 상품의 **재고 이벤트가 Medusa 상품 생성보다 먼저 처리**돼서다. 원인은 코드/매칭이 아니라 **순서**다.
(2026-08-13: `AY-` 신규 2,280 master 등록과 겹쳐 failed 1,343건 발생)

**대응 — 재고 이벤트를 유예해 상품 발행에 처리량을 몰아준다.** 삭제가 아니라 `next_attempt_at` 만 민다.
워커가 `next_attempt_at <= NOW()` 로 거르므로(`:263`) 유예분은 안 보이고, 시각이 지나면 자동 복귀한다.

```sql
-- 유예 (비파괴, 3시간 뒤 자동 복귀)
UPDATE inbox_events SET next_attempt_at = now() + interval '3 hours'
WHERE status='pending' AND event_type='ProductSellableQuantityChanged';

-- 앞당겨 되돌리기
UPDATE inbox_events SET next_attempt_at = now()
WHERE status='pending' AND event_type='ProductSellableQuantityChanged';
```

2026-08-13 실측: 유예 전 상품 이벤트가 시간당 ~102건(재고와 2:1로 뺏김) → 유예 후 전체 처리량(~350건/시)
독점. 상품 생성 완료 예상이 **7시간 → 2시간**. 재고 총 소요는 7.9→8.3시간으로 **30분만 손해**다.

### ⚠️ failed 는 `recalc-sellable` 로 못 되살린다 — inbox 행을 직접 깨워야 한다

`ProductSellableQuantityService`(`product-sellable-quantity.service.ts:311`)가

```ts
if (previous && !hasProductSellableQuantityProjectionChanged(projection, previous)) {
  return { projection, published: false };
}
```

라 **강제 발행 옵션이 없다.** 실패한 이벤트도 Core 프로젝션은 이미 최신값으로 갱신돼 있으므로,
`recalc-sellable` 을 다시 돌리면 전부 **"변동없음" 으로 스킵**된다 — 아무것도 안 고쳐진다.
`VARIANT_IDS` 로 찍어줘도 같다.

게다가 inbox 재시도는 `attempts=5` 에서 끝난다(`:680`). **한 번 failed 로 떨어지면 스스로 절대 안 돌아온다.**

```sql
-- 되살리기. ★ Medusa 상품이 실제로 생긴 뒤에 돌릴 것 (아니면 attempts 만 또 소진)
UPDATE inbox_events
SET status='pending', attempts=0, next_attempt_at=now(), error_message=NULL, failed_at=NULL
WHERE status='failed' AND event_type='ProductSellableQuantityChanged';
```

`created_at ASC` 로 처리되므로 되살려도 순서는 안 꼬인다. 되살리기 전 **Medusa 에 상품이 있는지 먼저 확인**한다:

```sql
-- core: 대상 master, medusa: handle 로 존재 확인 (handle = Core masterId)
SELECT count(*) FROM product WHERE handle = ANY(string_to_array('<masterId 목록>', ','));
```

### ⚠️ 동시성을 올리면 느려진다

`INBOX_MAX_CONCURRENT_HANDLERS`(deployments/lcnine/services/infra/services.ts)를 올리고 싶어지는데,
**직관과 반대다.** live 실측:

| 설정               | 처리량(안정 상태) | Medusa CPU 평균 |
| ------------------ | ----------------- | --------------- |
| 동시성 1 / 10초    | 분당 6건          | 41%             |
| 동시성 3 / 3초     | 분당 20건         | **90~93%**      |
| **동시성 2 / 3초** | 분당 20~25건      | **30~35%**      |

**2 는 3 과 같은 속도를 CPU 3분의 1 로 낸다.** 동시 3 은 태운 CPU 가 처리량으로 돌아오지 않는다 —
Medusa 1 vCPU 를 셋이 경합하며 요청당 시간만 늘었다. 즉 처리량 상한을 정하는 건 워커 설정이 아니라
Medusa 쪽이고, Medusa 는 valkey 사이드카 탓에 `scaling max 1` 이라 스케일아웃으로 못 푼다.

> 측정 주의 두 가지.
> ① 롤아웃 직후 5분은 lease 가 한꺼번에 풀려 **분당 40건 같은 버스트**가 찍힌다 — 그 값으로 판단하지 말 것.
> 최소 15분(3회 측정) 이상 지켜본 뒤 안정값을 본다.
> ② 동시성 3 구간에는 `recalc-sellable` 이 아직 돌고 있었다. CPU 90% 에 그 효과가 일부 섞였을 수 있다.
> 다시 재려면 다른 작업이 없는 새벽에 한 번에 하나씩 바꿔 잰다. 게다가 Medusa CPU 포화는 **결제 콜백 타임아웃** 전력이
> 있는 구간이다 — 재고 반영이 늦는 건 참을 수 있어도 결제 실패는 고객이 즉시 체감한다.

더 빠르게 하려면 동시성이 아니라 Medusa 를 키우거나(valkey 분리 선행) 호출 수를 줄여야 한다.

### 이벤트가 수만 건 나오는 건 재고 동기화가 아니라 ② 매칭이다

같은 날 실측 (전체 기간 CSV 5,921행으로 Ⓐ 실행):

| 작업                                   | 결과                                                |
| -------------------------------------- | --------------------------------------------------- |
| **Ⓐ 일일 재고 동기화** (전체 기간 CSV) | 재고 조정 390건 → **이벤트 339건** (몇 분이면 소화) |
| **② 대량 SKU 매칭**                    | 20,689건 matched → **이벤트 18,176건** (시간 단위)  |

A-3 은 variant 20,748개를 전부 재계산하지만 **값이 바뀐 것만 발행**한다(변동없음 20,410건).
그래서 15년치 전체 CSV 를 받아도 일일 이벤트는 수백 건이다 — 전체 기간으로 받는 편이 오히려 안전하다.

**그러므로 ②(대량 매칭)·정책 일괄 변경은 새벽에 돌린다.** 주문이 없는 시간대면 Medusa CPU 를
끝까지 써도 결제에 영향이 없다. 낮에 돌리면 큐가 하루 이상 밀린 채로 영업시간을 지난다.

**언제가 새벽인가 — 최근 30일 주문 실측: 04~07시 (05시는 30일간 1건).** 02~03시는 심야 주문이
남아 있어 04시 이후가 안전하고, 13~16시가 최악이다(주문의 30%). 자세한 분포와 CPU 포화 대응은
`docs/runbooks/medusa-cpu-saturation.md` 참조.

⚠️ **배포 직후에 대량 작업을 붙이지 말 것.** 갓 뜬 콜드 태스크가 큐를 떠안으면 스스로 회복하지
못하고 CPU 100% 에 고착한다 (2026-07-29: 50분간 지속, 재배포로만 풀림). 배포와 시간을 띄운다.

## 실행 순서 (전체 반영)

0. **Ⓐ-0 동기화 금지 목록 확인** (`scripts/sellmate/excluded.ts`) — 스크립트가 자동으로 거르지만, 새로 금지할 상품이 생겼으면 먼저 등록
1. 터널 + CSV 준비 — **한국 / 해외 두 벌**, `옵션코드`·**`미발송주문수`** 컬럼 포함해서 받을 것
   1-B. **`Ⓑ clear-reservations --apply`** ← Ⓐ 보다 먼저. 빼먹으면 재고가 이중으로 깎인다.
   dry-run 의 `🧮 reserved 카운터 어긋남` 이 0칸이 아니면 **복구 handle 목록을 apply 전에 뽑아두고**,
   apply 후 **Medusa 응답 캐시(1시간) → 스토어프론트 캐시 순서로** 깬다. 순서가 반대면 stale 이 다시
   굳어 헛수고다 (Ⓑ 섹션 "반영은 캐시 2겹" 참조)
2. `Ⓐ import-products` → `sync-stock` → `recalc-sellable` → 재고 동기화 + 이벤트 발행
   2-B. **`Ⓒ close-shipped-shipments`** ← Ⓐ 직후(주문수집의 `mark-core-shipped` 를 돌렸으면 그 직후). core 에 열린 채 남은 상자를 닫고 유령 예약을 푼다.
   빼먹으면 실재고가 있는 상품이 계속 품절로 나간다. 끝나고 출력된 `VARIANT_IDS` 로 `recalc-sellable` 한 번 더.
   2-C. **`Ⓖ settle-stock-allocation`** ← Ⓒ 다음. dry-run → `--apply`. Ⓐ·Ⓒ 는 원장·예약을 직접 써서 재고 배정을 맞추지 않는다.
   빼먹으면 기다리던 주문이 재고를 못 받고 판매 가능 수량이 높게 나간다.
   2-D. **`Ⓔ load-shelf-positions` → `Ⓕ build-location-master`** ← Ⓐ 다음. 선반 위치 갱신 후 새 칸이 있으면 로케이션을 만든다.
3. `② match-sku-to-variant` — `--rule A --apply` → `--rule B --report` 검토 → `--limit 20 --apply` 검증(admin "매칭됨" 확인) → 전체 `--apply`
4. **`②-B` 한국상품 `pre_stock_sellable`(선판매) 적용** ← 빼먹으면 한국상품이 품절된다
   (+ `②-C` 표에 예외 브랜드가 있으면 같이 다시 걸 것 — 신규 매칭분에는 안 걸려 있다)
5. **`Ⓐ A-3 recalc-sellable` 재실행** (`SINCE_HOURS` 넉넉히) → 신규 매칭분 품절 반영
6. (폐지, #1240) 입고예정일은 투영·이벤트가 채운다 — 별도 단계 없음
7. (선택) 스토어프론트 재배포 — restock-notice UI 변경이 있을 때만

**3→4→5 는 세트다.** 3 만 하고 4 를 빼면 한국상품이 품절되고, 5 를 빼면 아무것도 반영되지 않는다.

**일일 운영은 Ⓑ → Ⓐ → Ⓒ → Ⓖ → Ⓔ → Ⓕ** 다 (주문수집과 같이 — `mark-core-shipped` 를 돌렸으면 그 직후 Ⓒ). ② 는 신규매칭이 생겼을 때.
Ⓑ 는 Medusa 예약, Ⓒ 는 core 예약 — **둘 다 있어야 한쪽만 풀린 채 품절로 남지 않는다.**

## Claude 에게 시키는 법

다음처럼 요청하면 이 런북대로 진행한다:

- "셀메이트 재고 동기화 돌려줘 `<csv>`" → **Ⓑ → Ⓐ → Ⓒ → Ⓖ → Ⓔ → Ⓕ** (clear-reservations → A-1→A-2→A-3 → close-shipped-shipments → 영향 variant recalc → settle-stock-allocation → load-shelf-positions → build-location-master). Ⓐ-0 제외 목록은 스크립트가 자동 적용
- "재고가 셀메이트랑 다른데?" → ① `sync-stock` dry-run 으로 Core 대조(변동없음이면 Core 는 정상) → ② **Ⓑ 예약 누적** 확인 → ③ 미매칭 여부
- **"`Medusa product not found` 가 잔뜩 떴어" / "재고동기화 했는데 며칠째 반영이 안 돼"** → 「반영이 늦을 때」의
  **대량 상품등록 절** — 신규 등록 상품의 재고 이벤트가 Medusa 상품 생성보다 먼저 처리된 **순서 문제**다.
  코드·매칭을 파기 전에 `inbox_events` 의 `metadata->>'origin'` 과 pending 구성부터 본다.
  조치는 재고 이벤트 **유예**(`next_attempt_at`) → 상품 생성 완료 확인 → **failed 되살리기**.
  ⚠️ `recalc-sellable` 로는 안 고쳐진다 (변동없음 스킵)
- **"○○ 는 재고 있는데 왜 품절/일시품절이야?"** → **예약 두 곳을 다 본다.** 어드민 품목 화면이
  "구성 SKU 재고 부족" 인데 재고조정 창엔 수량이 있으면 **core 쪽(Ⓒ)** 이다 — 재고관리 > 재고 현황에서
  그 SKU 의 `예약 수량`이 `현재 수량`보다 크면 확정이다. 그게 아니면 **Ⓑ dry-run**
  (`🧮 reserved 카운터 어긋남` 이 0칸이 아니면 거기서 끝). 둘 다 0 이면 ②-C 진단표(Core판정)로 내려간다
- "○○ 는 재고동기화 하지 마 / 품절로 둬" → **Ⓐ-0** — `excluded.ts` 에 등록(코드로 강제) + `--set-manual-oos` 로 품절 고정 + 런북 표 갱신
- "입고예정일도 반영해줘" → 별도 단계 없음. 입고예정일은 선적·발주가 원천이고 투영이 채운다(#1240)
- "셀메이트 sku 매칭 돌려줘 (소량 먼저)" → ②
- "셀메이트 매칭 리포트 뽑아줘 `<csv>`" → ② dry-run + `--report`, 쓰기 없음
- "품절 처리 안 되는 상품 매칭 붙여줘 `<csv>`" → ② `--rule A --apply` → `--rule B` 리포트 검토 → apply → **Ⓐ A-3 recalc-sellable 까지**
- "입고예정 Medusa 에 동기화해줘" → ③
- "○○ 브랜드는 해외라 품절되면 안 돼, 선판매로 바꿔줘" → **②-C** (`set-sellable-policy --flag pre_stock_sellable --on`) → **Ⓐ A-3 recalc-sellable 까지**. 적용한 예외는 ②-C 표에 한 줄 추가할 것
- "셀메이트 재고 파이프라인 전체 돌려줘 `<csv>`" → Ⓐ②③ 순서대로 (각 단계 dry-run→검증→apply)

요청 시 CSV 경로만 주면 된다. live 운영 쓰기는 매번 dry-run 으로 먼저 검증하고 확인받은 뒤 `--apply` 한다.
