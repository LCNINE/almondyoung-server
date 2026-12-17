# 상품 동기화 라우트 (1단계) 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** channel-adapter 의 상품 수정을 우리 Medusa 라우트로 옮긴다. 동작은 바뀌지 않는다.

**Architecture:** Medusa 에 기본 상품 수정 라우트와 요청·응답이 같은 `POST /admin/product-sync/products/:id` 를 만든다. adapter 는 `updateProduct` 한 곳만 새 주소로 바꾸고, 404 본문으로 «상품 없음»과 «라우트 없음»을 가른다.

**Tech Stack:** Medusa 2.13.4, NestJS 11, Jest

**Spec:** `docs/superpowers/specs/2026-12-18-product-sync-route-design.md`

## Global Constraints

- 작업 위치: 워크트리 `.claude/worktrees/product-sync-route`, 브랜치 `feat/product-sync-route`. 루트와 `apps/medusa` 의 `node_modules` 는 메인 체크아웃 것을 심볼릭 링크한다.
- 라우트 경로는 정확히 `/admin/product-sync/products/:id`, 본문 한도 `2mb`.
- 새 상품 생성, `setProductToDraft`, variant 짝 맞추기, 재고 연결 코드는 건드리지 않는다.
- jest 는 `--maxWorkers=2`. Medusa 통합 스펙은 postgres·redis 를 임시 컨테이너로 띄워 돌리고 끝나면 지운다(`DB_HOST` 는 `localhost`).
- 레포가 공개다. 커밋·PR 에는 호환성 내용만 적는다.

## Review Focus

1. **adapter 가 Medusa 보다 먼저 뜬 동안의 수정**: 상품을 새로 만들지 않고, 나중에 다시 시도한다. → Task 2
2. **가격 단계에서 실패한 뒤의 재전송**: 새 variant 까지 가격이 들어간 상태로 맞춰진다. → Task 1
3. **옵션이 많아 본문이 100KB 를 넘는 상품**: 413 없이 수정된다. → Task 1
4. **배송 없는 상품(`shipping_profile_id: null`)**: 배송 프로필 연결이 풀린다. → Task 1
5. **Medusa 재기동으로 연결이 끊긴 경우**: 지금처럼 일시 오류로 분류된다. → Task 2

---

### Task 1: Medusa 라우트

**Files:**
- Create: `apps/medusa/src/api/admin/product-sync/products/[id]/route.ts`
- Create: `apps/medusa/src/api/admin/product-sync/middlewares.ts`
- Modify: `apps/medusa/src/api/admin/middlewares.ts` (배열 끝에 펼친다)
- Test: `apps/medusa/integration-tests/http/product-sync.spec.ts`

**Interfaces:**
- Produces: `POST /admin/product-sync/products/:id` → 200 `{ product }` | 404 `{ type: 'not_found', message }` | 400 `{ type: 'invalid_data', message }`
- Produces: `adminProductSyncRoutesMiddlewares: MiddlewareRoute[]`

- [ ] **Step 1: 실패하는 통합 스펙을 쓴다**

`setupCommerce` 의 `adminHeaders` 를 쓴다(`FakeWallet`·`WALLET_BASE_URL` 설정은 `partial-cancel.spec.ts` 와 같게). 테스트마다 `색상: [빨강, 파랑]`, variant 2개, 각 1000원인 draft 상품을 `/admin/products` 로 새로 만든다. `sync(id, body)` 는 새 라우트 호출, `state(id)` 는 제목과 옵션(이름, 정렬한 값)과 variant(sku, 옵션값, 가격) 조회다. 배송 프로필은 `setupCommerce` 의 `groups.flat.shippingProfileId`.

```ts
it('같은 내용을 다시 보내면 그대로다')            // 200, state 가 보내기 전과 같다
it('옵션값과 variant 를 더한다')                  // 값 [빨강, 초록, 파랑], variant 3개, 초록 가격 [1000]
it('옵션 이름을 바꾼다')                          // 옵션이 ['컬러', [빨강, 파랑]] 하나, variant 2개 유지
it('빠진 variant 와 옵션값을 지운다')             // 값 [빨강], variant 1개
it('다른 상품의 같은 이름 옵션은 건드리지 않는다') // 상품 b 의 state 가 그대로
it('가격 단계에서 실패해도 다시 보내면 맞춰진다')
// PRICING 의 upsertPriceSets 를 mockRejectedValueOnce → 초록 추가 요청이 500.
// 상품을 다시 조회해 sku 로 세 variant 의 id 를 채워 보낸다 → 200, 초록 가격 [1000]
it('100KB 를 넘는 본문을 받는다')                 // metadata.blob 150,000자 → 200
it('shipping_profile_id 가 null 이면 배송 프로필 연결을 푼다')
// query.graph product 의 shipping_profile 이 전에는 있고 뒤에는 없다
it('응답이 기본 상품 수정 라우트와 같은 필드를 준다')
// 같은 { title } 을 두 라우트에 보내 product 와 variants[0] 의 정렬한 키 목록이 같다
it('없는 상품은 404 not_found 본문을 준다')       // status 404, data.type === 'not_found'
it('모르는 필드는 400 이다')                      // { nope: 1 } → 400, data.type === 'invalid_data'
```

- [ ] **Step 2: 돌려서 실패를 확인한다**

```bash
docker run -d --name psync-pg -e POSTGRES_PASSWORD=exp -p 127.0.0.1:55432:5432 --tmpfs /var/lib/postgresql/data postgres:16
docker run -d --name psync-redis -p 127.0.0.1:56379:6379 redis:7
cd apps/medusa && DB_HOST=localhost DB_PORT=55432 DB_USERNAME=postgres DB_PASSWORD=exp \
  DATABASE_URL=postgres://postgres:exp@localhost:55432/postgres REDIS_URL=redis://localhost:56379 \
  TEST_TYPE=integration:http NODE_OPTIONS=--experimental-vm-modules \
  npx jest --runInBand --forceExit --runTestsByPath integration-tests/http/product-sync.spec.ts
```
기대: 새 라우트를 부르는 테스트가 404(HTML 본문)로 실패한다.

- [ ] **Step 3: 라우트와 미들웨어를 만든다**

`route.ts` 의 `POST` 는 2.13.4 의 `@medusajs/medusa/dist/api/admin/products/[id]/route.js` 의 `POST` 와 같은 순서다: `refetchEntity` 로 존재 확인 → 없으면 `MedusaError(NOT_FOUND)` → `updateProductsWorkflow` (`selector: { id }`, `update`, `additional_data`) → 다시 읽어 `{ product }`. `remapKeysForProduct`·`remapProductResponse` 는 `@medusajs/medusa/api/admin/products/helpers` 에서 가져온다.

미들웨어는 `bodyParser: { sizeLimit: '2mb' }`, `validateAndTransformBody(AdminUpdateProduct)`, `validateAndTransformQuery(AdminGetProductParams, retrieveProductQueryConfig)`. 셋 다 `@medusajs/medusa/api/admin/products/{validators,query-config}` 의 것을 쓴다.

라우트 머리 주석에 두 가지를 적는다: 2.16 부터 기본 라우트가 `options` 를 받지 않아 따로 둔다는 것, 실패하면 되돌아가지 않고 재전송으로 맞춰진다는 것.

- [ ] **Step 4: Step 2 의 jest 명령을 다시 돌린다.** 기대: 11개 통과

- [ ] **Step 5: `cd apps/medusa && npx tsc --noEmit -p .`** 기대: 에러 수가 develop 보다 늘지 않는다(2.13.4 기준선 4개)

- [ ] **Step 6: 커밋** — `[medusa] 상품 동기화 전용 수정 라우트를 만든다`

### Task 2: adapter 를 새 라우트로 옮긴다

**Files:**
- Modify: `apps/channel-adapter/src/adapters/medusa/medusa.client.ts` (`updateProduct`, `upsertProduct` 의 404 판정)
- Modify: `apps/channel-adapter/src/adapters/medusa/transient-error.ts` (`TRANSIENT_CODES`)
- Test: `apps/channel-adapter/src/adapters/medusa/medusa.client.spec.ts`, `transient-error.spec.ts`

**Interfaces:**
- Consumes: Task 1 의 라우트. 기존 `postAdmin(path, body): Promise<{ status, body }>` (HTTP 상태로 던지지 않는다)
- Produces: `updateProduct(medusaProductId: string, payload: Partial<MedusaProductPayload>): Promise<MedusaProduct>` — 시그니처 그대로. 실패하면 `Error & { status: number; type?: string; code?: string }` 를 던진다

- [ ] **Step 1: 실패하는 스펙을 쓴다** (`describe('MedusaClient.upsertProduct 수정 경로')`, `global.fetch` 를 가짜로 둔다)

```ts
it('새 라우트로 options 까지 한 번에 보낸다')
// fetch 1회, URL 끝이 '/admin/product-sync/products/prod_1', 본문에 options·variants(id 채워짐), action 'updated'
it('not_found 본문의 404 면 handle 로 찾고, 없으면 새로 만든다')
// 404 { type: 'not_found', message: 'x' } → createProductChunked 1회, action 'created'
it('본문에 not_found 가 없는 404 면 만들지 않고 던진다')
// 404 본문 없음 → rejects { status: 404, code: 'MEDUSA_ROUTE_MISSING' }
// createProductChunked 와 findProductByHandle 은 0회, isTransientMedusaError(error) === true
it('400 은 Medusa 의 메시지와 상태를 그대로 던진다')
// 400 { type: 'invalid_data', message: 'boom' } → message 'boom', status 400, isTransientMedusaError false
it('연결이 끊기면 일시 오류다')
// fetch 가 TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }) 로 거절 → isTransientMedusaError true
it('503 은 일시 오류다')                          // isTransientMedusaError true
```
`transient-error.spec.ts`: `{ status: 404, code: 'MEDUSA_ROUTE_MISSING' }` 는 true, `{ status: 404 }` 는 false.

- [ ] **Step 2: `npx jest --maxWorkers=2 apps/channel-adapter/src/adapters/medusa/medusa.client.spec.ts apps/channel-adapter/src/adapters/medusa/transient-error.spec.ts`** 기대: 새 테스트가 실패한다

- [ ] **Step 3: 구현한다**

`updateProduct` 는 `postAdmin('/admin/product-sync/products/' + encodeURIComponent(id), { ...payload })` 를 부른다. 2xx 인데 `body.product` 가 없으면 지금처럼 던진다. 2xx 가 아니면 `body.message`(없으면 `status <n>`)를 메시지로 하는 오류에 `status`·`type` 을 달아 던진다. 404 이고 `type` 이 `not_found` 가 아니면 `code: 'MEDUSA_ROUTE_MISSING'` 을 단다.

`upsertProduct` 의 `is404` 는 `status === 404 && type === 'not_found'` 로 바꾼다. 같은 `try` 안의 `enrichPayloadWithExistingVariantIds` 는 SDK 로 상품을 먼저 읽고, 지워진 상품이면 거기서 `type` 없는 SDK 404 가 난다. 이 조회의 404 는 기존 라우트라 «상품 없음»이 맞으므로 지금처럼 새로 만들기로 이어져야 한다. 그래서 조회와 수정의 404 판정을 나눈다. 이 경우의 테스트도 Step 1 에 더한다:

```ts
it('수정 전에 variant 를 읽다가 404 면 새로 만든다') // product.retrieve 가 { status: 404 } 로 거절 → action 'created'
```

- [ ] **Step 4: Step 2 의 명령을 다시 돌린다.** 기대: 전부 통과

- [ ] **Step 5: `npx jest --maxWorkers=2 apps/channel-adapter` 와 `npm run type-check`.** 기대: 실패 0, 에러 0

- [ ] **Step 6: 커밋** — `[channel-adapter] 상품 수정을 상품 동기화 라우트로 보낸다`

### Task 3: 이어 붙인 확인과 PR

- [ ] **Step 1:** Medusa 통합 스펙 전체를 Task 1 의 환경으로 돌린다(`--testPathPattern` 대신 `integration-tests/http` 를 `--rootDir` 기준으로 전부). 약 17분. 기대: 실패 0. 끝나면 `docker rm -f psync-pg psync-redis`
- [ ] **Step 2:** 브랜치를 push 하고 PR 을 연다. 본문에 «#1215 선행 작업», «마이그레이션 없음, Medusa·ChannelAdapter 배포», 배포 뒤 확인(상품 하나를 다시 발행해 `Sync completed … (updated)` 로그와 상세 화면 확인)을 적는다
