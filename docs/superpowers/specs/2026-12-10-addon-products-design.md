# 선택 옵션(추가 상품) 설계

이슈 #1767 (트래커 #1764). 결정 경위는 이슈 본문과 시안을 따른다.

## 목표

필수 옵션과 별개로, 이미 등록된 다른 상품의 품목을 본품의 선택 옵션으로 연결해 함께 판다. 선택 옵션은 장바구니·주문에서 본품과 별도 줄이며 재고·가격·출고·환불은 연결된 상품의 것을 그대로 쓴다. 품목 구조와 Medusa 품목 동기화는 바꾸지 않는다.

범위 밖: "기장 수선 요청" 같은 글자 요청, 어드민 주문 화면에서 선택 옵션을 묶어 보이기(core 에 저장까지만 한다).

## 확정한 규칙

- 연결은 한 단계까지만. 선택 옵션이 있는 상품은 남의 선택 옵션이 될 수 없고, 남의 선택 옵션인 상품은 선택 옵션을 가질 수 없다.
- 자기 자신의 품목은 연결할 수 없다.
- 추가 상품 전용 스위치를 켠 상품은 상품 목록·카테고리·검색에서 빠진다. 상세 조회와 장바구니 담기는 막지 않는다.
- 연결 변경은 초안에서 고치고 게시해야 쇼핑몰에 나간다.
- 리뷰 작성 버튼은 본품 줄에만 둔다.
- 반품에서 본품을 체크하면 같은 묶음의 선택 옵션이 함께 체크되고, 고객이 풀 수 있다. 선택 옵션만 반품도 된다.

## 1. 저장 (core 카탈로그)

`product_master_versions` 에 두 칸을 더한다.

| 칸 | 타입 | 기본값 |
|---|---|---|
| `addons` | jsonb `ProductAddon[]` | `'[]'` NOT NULL |
| `is_addon_only` | boolean | `false` NOT NULL |

```ts
type ProductAddon = {
  masterId: string;   // 연결된 상품
  variantId: string;  // 연결된 상품의 core 품목
  label: string | null; // 쇼핑몰 표시명, null 이면 연결 상품 이름(+옵션)
  sortOrder: number;
};
```

초안 생성(`createDraftVersion`)은 부모 버전 행을 펼쳐 복사하므로 별도 복사 코드가 없다. `compareVersions` 의 비교 칸 목록에 두 칸을 더한다.

검사(저장 시와 게시 시 둘 다, 실패하면 `BadRequestError`):
1. `variantId` 가 `masterId` 의 활성 버전에 있는 품목이다.
2. `masterId` 가 자기 자신이 아니다.
3. 연결 상품의 활성 버전 `addons` 가 비어 있다.
4. 자기 상품이 다른 상품 활성 버전의 `addons` 에 들어 있지 않다(`addons @> '[{"masterId":…}]'`). 단 자기 `addons` 가 비어 있으면 통과.
5. 같은 `variantId` 중복 없음.

API: `PUT /masters/:masterId/versions/:versionId/addons` (초안만, `catalog.product.write`), 응답과 `GET` 에는 연결 상품 이름·옵션·판매가·판매 가능 수량을 붙여 준다(어드민 표시용). `is_addon_only` 는 기존 마스터 수정 DTO 에 `isAddonOnly` 로 더한다(`isOverseas` 와 같은 경로).

## 2. 동기화와 숨김

- 스냅샷(`packages/event-contracts/streams/product.stream.ts`)에 `addons`, `isAddonOnly` 를 인터페이스·zod 둘 다 더한다(선택 필드, 옛 이벤트 호환).
- channel-adapter `pim-to-medusa.transformer.ts` 가 `product.metadata.addons`, `product.metadata.isAddonOnly` 로 옮긴다. `apps/medusa/src/scripts/lib/transformer.ts` 도 같게.
- Medusa 숨김: `product-sorting/service.ts` SQL 에 `metadata->>'isAddonOnly' IS DISTINCT FROM 'true'`, `/store/products` 목록 응답 필터(카테고리·홈 목록이 이 경로를 쓴다. 질의에 `id`·`handle` 이 있으면 거르지 않는다 — 검색 결과·찜·최근 본 상품·상세가 그 방식으로 부른다), 멤버십관 쿼리.
- 검색: 색인 문서에 `is_addon_only`, 질의에 must_not.
- 가격·재고는 동기화하지 않는다. 쇼핑몰이 연결 상품을 handle(= masterId)로 불러와 `variant.metadata.pimVariantId` 로 품목을 찾아 그 값을 쓴다. 추가 상품 가격이 바뀌어도 본품 재게시가 필요 없다.

## 3. 장바구니·주문 줄 표시

담기 한 번마다 쇼핑몰이 키(uuid) 하나를 만든다.

- 그때 담는 본품 줄: `metadata.addon_group = key` (선택 옵션을 하나도 안 골랐으면 붙이지 않는다 → 기존 줄 합치기 그대로)
- 선택 옵션 줄: `metadata.addon_of = key`

규칙:
- 화면은 같은 키의 선택 옵션 줄을 그 묶음의 마지막 본품 줄 아래에 붙인다. 묶음 본품이 장바구니에 없으면(이론상 없음) 일반 줄로 보인다.
- 본품 줄을 지워 같은 키의 본품 줄이 하나도 남지 않으면 선택 옵션 줄도 한 번의 일괄 삭제로 같이 지운다.
- 선택 옵션의 X 는 그 줄만 지운다.
- 바로구매(`createBuyNowCart`)도 같은 metadata 를 붙인다.

Medusa 주문 줄은 장바구니 줄 metadata 를 그대로 물려받는다.

core 까지:
- `orders.stream.ts` 줄 스냅샷에 `addonGroupKey?`, `addonOfKey?` (인터페이스·zod)
- channel-adapter `medusa-order.source.ts` `buildLine` 이 metadata 에서 읽는다
- `sales_order_lines` 에 nullable `addon_group_key`, `addon_of_key` (추가 마이그레이션 → 마이그 먼저, 배포 나중)
- `sales-orders.service.ts` 저장. `line-composition.ts`(외주 판정)·`send-extra.handler.ts`(추가 발송 줄)는 선택 옵션과 무관해 건드리지 않는다

## 4. 어드민

- 상품 상세 기본 정보에 "추가 상품 전용" 체크박스(해외직구 옆).
- 품목 섹션 아래 "선택 옵션 (추가 상품)" 섹션. 초안 버전일 때만 편집.
  - [+ 추가 상품 연결] → 주문입력의 `product-picker`(core 품목 다중 선택) 재사용
  - 줄: 끌어서 정렬 / 연결 상품명·옵션 / 표시명 입력 / 판매가 / 판매 가능 수량 / 삭제
  - 저장 실패 사유(400)를 그대로 보여 준다.
- 새 훅은 `permission` 을 선언한다(`mutation-guard` 게이트).

## 5. 쇼핑몰

- 상품 상세 PC(`product-actions`)·모바일 시트(`mobile-actions`): 필수 옵션 아래 "선택 옵션" 체크박스 목록(표시명 + 가격). 제목 옆 안내 문구 없음. 품절이면 "품절" 표시·비활성.
  - 체크하면 선택 목록에 "선택 옵션" 표시가 붙은 별도 줄, 수량 따로. 체크 해제·X 로 뺀다.
  - 본품 줄이 없으면 담기·바로구매 비활성.
- 장바구니: 3절 규칙대로 묶어 보이고 묶음 삭제.
- 구매함: 주문 카드 안에서 선택 옵션 줄을 본품 아래에 붙인다. 모바일 더보기는 가로 점(⋯) 버튼으로 상태 줄 오른쪽 끝, 버튼 줄은 주요 버튼 두 개. 선택 옵션 줄엔 리뷰 버튼 없음.
- 반품 신청: 본품 체크 시 같은 묶음 선택 옵션 자동 체크(풀 수 있음).

## 6. 엑셀 대량 업로드

`form-export.sheets.ts`:
- 새 시트 **선택옵션**: `상품키` / `연결상품`(같은 파일의 상품키 또는 등록된 상품코드) / `연결조합`(조합 시트 표기, 옵션 없는 상품이면 빈칸) / `표시명` / `정렬`
- 상품 시트에 `추가상품전용`(Y/N)

규칙은 수량할인과 같다: 한 상품의 행 묶음을 통째로 비교·교체, 그 상품 행이 없으면 변경 없음, 시트가 있는데 필수 열이 빠지면 업로드 거절, 양식 내려받기에 지금 연결을 미리 채움. `연결상품` 이 "없음" 인 행 하나면 그 상품의 연결을 전부 끊는다. 검사는 1절과 같고 행 번호를 붙여 보고한다.

## 테스트

- core: 검사 1~5 단위 스펙, 초안 복사 시 `addons` 유지, 스냅샷에 실림.
- channel-adapter: transformer metadata, `buildLine` 키 전달.
- medusa: products-sorted·목록 필터에서 빠지고 상세는 남는다.
- search: 색인 필드·must_not.
- 엑셀: 파서·비교·적용("없음" 포함) 스펙.
- 쇼핑몰: 묶음 계산(붙여 보이기·같이 지울 줄 고르기·반품 자동 체크)을 순수 함수로 두고 스펙.

## 배포 순서

1. core 마이그레이션(카탈로그 두 칸, 주문 줄 두 칸) → Core 배포
2. channel-adapter·search·Medusa 배포(새 필드는 선택이라 순서 무관)
3. 어드민·쇼핑몰 배포
