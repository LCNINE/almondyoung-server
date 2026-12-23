# Medusa 내부에 기댄 곳

Medusa 가 «지원한다»고 문서에 적지 않은 것(내부 속성·`dist` 경로·동작)에 우리 코드가 기대는 자리의 목록이다.
문서화된 확장점으로 풀 수 없을 때만 쓰고, 쓰면 **여기에 한 줄을 더한다.** 각 줄에는 그 가정이 깨졌을 때 빨개지는 스펙이 있어야 한다.

**Medusa 를 올릴 때:** 아래 «지키는 스펙»을 전부 돌리고, 빨개진 줄은 «깨지면» 칸대로 다시 판단한다. 문서화된 방법이 새로 생겼으면 옮기고 줄을 지운다.

| 무엇에 기대나 | 어디서 | 왜 | 깨지면 | 지키는 스펙 |
|---|---|---|---|---|
| 스토어 조회의 깊이 제한: 요청 객체의 `storeRelationsLimit` 를 지우면 관계 깊이 검사를 건너뛴다 | `src/api/store/field-selection.ts` | 장바구니·주문 라우트가 깊이를 3 으로 막는데 화면은 `*items.variant.options.option`(4)을 쓴다. 코어 라우트의 값은 전역 설정(`http.storeRelationsLimit`)으로도 못 올린다. 우리 목록이 정확한 경로만 통과시키므로 이 검사는 겹친다 | 그 필드를 요청하는 화면(장바구니·결제·주문 상세)이 400 을 받는다. 화면이 품목의 옵션 스냅숏을 쓰게 바꾸거나, 조회 라우트를 우리 경로로 복제해 자체 깊이 값을 준다 | `integration-tests/http/store-field-allowed.spec.ts` |
| 스토어 조회의 허용 목록: 요청 객체의 `allowed` 배열에 더한 필드를 코어가 허용한다 | `src/api/store/field-selection.ts` | 문서의 `allowFields` 미들웨어가 하는 일과 같다. 경로마다 목록이 달라 미들웨어 하나에서 직접 더한다 | 화면이 쓰는 깊은 필드가 오류 없이(200) 비어 온다 | `integration-tests/http/store-field-allowed.spec.ts` |
| 코어 라우트의 검증기·조회 설정·응답 도우미를 `@medusajs/medusa/api/...` 에서 가져온다 | `src/api/admin/product-sync/`, `src/api/store/field-selection.ts` | 우리 라우트의 요청·응답을 코어 라우트와 같은 모양으로 유지한다 | 빌드나 부팅에서 import 가 실패한다(조용히 깨지지 않는다) | `integration-tests/http/product-sync.spec.ts`, `integration-tests/http/store-field-selection.spec.ts` |
| 프로모션 조건 속성 목록을 `dist/api/admin/promotions/utils/rule-attributes-map.js` 에서 읽는다 | `src/modules/promotion-meta/__tests__/issuance-rules-engine-drift.unit.spec.ts` | 엔진이 새 조건 속성을 더하면 발급 규칙 분류표를 다시 보게 한다 | 스펙이 빨개진다 — 그게 목적이다 | 그 스펙 자신 |
| 조립된 워크플로의 단계 순서를 `WorkflowManager.getWorkflow(...).flow_` 로 읽는다 | `src/workflows/line-item-reservation/__tests__/workflow-composition.unit.spec.ts` | 워크플로 조립 오류와 단계 순서를 부팅 전에 본다 | 스펙이 빨개진다. 조립을 읽는 다른 방법을 찾는다 | 그 스펙 자신 |
| `updateProductsWorkflow` 가 `option_ids` 를 «새 옵션 연결 → variant 수정 → 옛 옵션 해제» 순서로 처리한다 | `src/workflows/product-sync/sync-product.ts` | 옵션 이름 변경·교체를 한 번에 맞춘다 | 옵션을 바꾸는 상품 동기화가 실패한다 | `integration-tests/http/product-sync.spec.ts`, `integration-tests/http/product-sync-options.spec.ts` |
| `method` 를 적은 우리 미들웨어가 같은 경로의 코어 `authenticate` 뒤에 돈다 | `src/api/middlewares.ts`(`/auth/token/refresh`), `src/api/auth/prepare-token-refresh.ts` | 코어가 채운 `auth_context` 에 옛 토큰의 로그인 방식을 더한다 | 옛 토큰의 연장이 401 로 거절돼 만료 뒤 다시 로그인해야 한다 | `integration-tests/http/sso-token-refresh.spec.ts` |
| `createPriceListPricesWorkflow` 가 같은 옵션·통화의 가격을 덮어쓰지 않고 새 행으로 넣는다(수량 조건을 안 적으면 기존 행과 다른 가격으로 본다) | `src/workflows/membership-price/workflows.ts` | 새 가격을 넣은 뒤 옛 행을 id 로 지워 멤버십가가 비는 순간을 없앤다 | 기존 행이 덮이면 뒤이은 삭제가 새 가격까지 지워 멤버십가가 빈다. 금액을 `updatePriceListPricesWorkflow` 로 고치게 바꾼다 | `integration-tests/http/membership-price-sync.spec.ts` |
