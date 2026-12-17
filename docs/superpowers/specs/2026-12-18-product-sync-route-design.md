# 상품 동기화 라우트 설계

이슈: #1215 (Medusa 2.24.x 업그레이드의 선행 작업)

## 왜

channel-adapter 는 기존 상품을 고칠 때 상품·옵션·variant·가격을 `POST /admin/products/:id` 한 번에 보낸다. Medusa 2.16 부터 이 라우트는 `options` 를 400 으로 거절한다. 그대로 올리면 기존 상품의 수정이 쇼핑몰에 반영되지 않는다.

업그레이드 배포에 실리는 변경을 줄이려고, 지금 버전(2.13.4)에서 우리 라우트로 먼저 옮긴다. 업그레이드 때는 그 안쪽만 바꾼다.

## 목표와 범위

- 목표: 상품 수정 호출을 업그레이드와 떼어 놓는다. 1단계에서 손님·운영자가 보는 동작은 바뀌지 않는다.
- 안 하는 것: 새 상품 생성, draft 전환(`setProductToDraft`), variant 짝 맞추기, 재고 연결, 전역 옵션 사용.
- 실패로 보는 것: 배포 순서 때문에 상품이 중복 생성되거나, 동기화가 조용히 빠지는 것.

## 방법

| 방법 | 판단 |
|---|---|
| **A. 우리 라우트 (선택)** | 호출이 계속 한 번이고, 업그레이드 전에 adapter 를 옮길 수 있다 |
| B. adapter 가 옵션 API 와 상품 API 를 차례로 호출 | 옵션 API 가 2.13.4 에 없어 업그레이드와 같은 날 배포해야 한다 |
| C. 기본 라우트 덮어쓰기 | 업그레이드가 매칭을 바꾸면 조용히 깨진다. CLAUDE.md 가 지양한다 |

## 보장하는 것: 되돌리기가 아니라 «다시 보내면 맞춰진다»

`updateProductsWorkflow` 는 중간에 실패해도 상품을 되돌리지 못한다. 보상 단계가 `Option value [object Object] does not exist for option 0` 으로 실패한다. 2.13.4 와 2.24.3 에서 같다(2026-12-18, 가격 단계에 오류를 넣어 확인).

그래서 기준은 재전송이다. adapter 는 실패를 기록하고 다시 보내며, 보낼 때마다 Medusa 의 현재 variant 를 읽어 id 를 채운다. 같은 스냅샷을 다시 보내면 원하는 상태가 되어야 한다.

기본 라우트는 이 기준도 채우지 못한다. 새 variant 를 만들고 가격 단계에서 멈추면 그 variant 에는 가격 묶음이 없고, 다시 보내도 `updateProductsWorkflow` 가 가격을 오류 없이 버린다. 우리 라우트는 `syncProductWorkflow` 가 빠진 가격 묶음을 먼저 만들어 잇는다.

## 1단계 — 지금 버전

- Medusa: `POST /admin/product-sync/products/:id`. 요청 본문·쿼리·응답은 `POST /admin/products/:id` 와 같고, 안에서 `syncProductWorkflow`(빠진 가격 묶음 채우기 → `updateProductsWorkflow`)를 부른다. 본문 한도는 2MB.
- 없는 상품은 404 와 `{ "type": "not_found" }`.
- channel-adapter: `MedusaClient.updateProduct` 만 새 주소로 바꾼다.
- 404 를 둘로 가른다. 본문이 `type: not_found` 면 상품이 지워진 것이라 다시 만든다. 본문에 그 값이 없으면 라우트가 아직 없는 것이라 **만들지 않고** 나중에 다시 시도한다. SST 는 두 서비스의 배포 순서를 보장하지 않으므로 이 구분이 필요하다.

## 2단계 — 업그레이드 PR

라우트 안쪽만 바꾼다.

1. 원하는 옵션을 지금 옵션과 이름으로 비교해, 없는 옵션(`is_exclusive: true`)과 값을 만든다.
2. `updateProductsWorkflow` 에 `options` 대신 `option_ids` 를 넘긴다. 2.24.3 은 새 옵션 연결 → variant 수정 → 옛 옵션 해제 순서로 처리한다(코드로만 확인, 이때 실제로 돌려 본다).
3. 안 쓰는 옵션값을 지운다.

세 단계 모두 다시 실행해도 같은 결과여야 한다. 1단계의 통합 스펙을 고치지 않고 통과시키는 것이 기준이다.

## 배포

마이그레이션 없음. Medusa 와 ChannelAdapter 를 함께 배포해도 된다. 되돌릴 때도 순서는 상관없지만 둘 다 되돌린다. Medusa 만 되돌리면 상품 수정이 라우트를 기다리다 약 19시간 뒤 실패로 끝난다.
