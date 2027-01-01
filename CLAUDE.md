# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Almondyoung Server** is a NestJS monorepo for an integrated e-commerce/logistics platform. It includes backend microservices, a Medusa-based commerce layer, and frontend apps.

### Backend Apps (`apps/`)
| App | Purpose |
|-----|---------|
| `core` | Main API server. WMS + PIM 도메인을 모두 포함하는 통합 백엔드. 배포 이름 `Core` (hostname `core.…`). |
| `user-service` | Auth, user accounts |
| `wallet` | Payments, BNPL, refunds |
| `membership` | Subscription/membership management |
| `notification` | Push/email/SMS notifications |
| `channel-adapter` | Marketplace integrations (Naver, Coupang) |
| `file-service` | File upload/storage (S3) |
| `search` | Elasticsearch/OpenSearch product search |
| `analytics` | Analytics data collection |
| `ugc-service` | User-generated content (reviews) |
| `ai` | AI 어시스턴트(도구 호출 채팅) + 상품 상세설명 초안. 다른 서비스는 전부 HTTP 로 부른다 |

### Frontend Apps
- `apps/admin-web` — Next.js admin dashboard
- `apps/wallet-web` — Wallet/payment frontend
- `apps/medusa` — Medusa commerce backend

### Shared Libraries (`libs/`)
- `@app/db` — Drizzle ORM base, `DbService<Schema>`, `@InjectTypedDb` decorator
- `@app/events` — Kafka event bus with transactional outbox, DLQ, graceful shutdown
- `@app/authorization` — RBAC authorization module
- `@app/auth-core` — JWT auth core
- `@app/roles` — Role definitions
- `@app/shared` — Common utilities
- `@app/tenancy` — 테넌트 목록(`TENANT_LIST`)·전환 모드(`TENANT_GATE_MODE`)·앱 설정 T(`SERVED_TENANT_ID`)를 읽고 검증한다. 기본값·기본 테넌트가 없어 틀리면 기동 거부. Kafka 소비 앱 + file-service 의 루트 모듈이 `TenancyModule` 을 import 한다(`libs/tenancy/src/guards/tenancy-wiring.spec.ts`). 값의 SoT 는 lcnine-auth 의 `TenantList` 시크릿·`tenantGateMode` 한 줄이고 services 앱은 SSM 으로 받는다

## Development Commands

### Starting Services
```bash
npm run start:main:dev         # core server (watch, loads apps/core/.env)
npm run start:user-service:dev # User service
npm run start:wallet:dev       # Wallet
npm run start:membership:dev   # Membership
npm run start:channel-adapter:dev  # Channel adapter
npm run start:search:dev       # Search
npm run start:ugc-service:dev  # UGC service
npm run start:ai:dev           # AI (어시스턴트·상품설명)
npm run start:admin-web:dev    # Admin Next.js dev server
```

Note: Some services use `./scripts/with-ipv4.sh dotenv -e apps/<name>/.env` for env loading.

#### 로컬 전 과정(E2E) — 세 명령의 «역할이 다르다»

```bash
npm run bootstrap:e2e:local     # ① 만든다  — 컨테이너·마이그·시드·키 배치. 멱등
npm run start:all:local         # ② 띄운다  — E2E 11개 앱 + sms-stub
npm run preflight:e2e:local     # ③ 판정한다 — 읽기 전용. 클릭하기 직전
```

**인프라(kafka·postgres·redis)를 띄우는 건 bootstrap 이다.** `start-all` 은 :9092 가 닫혀 있으면
거절하고(channel-adapter·wallet·membership 이 `KafkaJSNonRetriableError` 로 죽는다), `preflight` 는 재기만 한다.
bootstrap 은 이미 건강한 kafka 를 재기동하지 않는다 — 그러면 돌고 있는 세션을 죽인다.

**판정자(preflight)는 고치지 않는다** — 고치기까지 하면 초록불이 「원래 옳았다」의 증거가 아니라
「방금 내가 고쳤다」가 되어 신호가 사라진다. preflight 의 모든 ✗ 는 어느 명령이 고치는지를 함께 적는다.

bootstrap 은 **테넌트 2**(로컬 전용 값 `rehearsal`)도 만든다 — 만들기 스크립트(`scripts/tenancy/create-tenant/`)의 로컬 리허설이다.
테넌트 2 는 ② 모드에서만 섬긴다: `E2E_GATE_MODE=reject npm run start:all:local`. 자세한 건 `docs/local-e2e-environment.md` §2-C.
테넌트 격리는 네 번째 명령 `npm run isolation:check:local`(쓰기·정지 스위치까지는 `-- --write`)이 판정한다 — 라이브의 `npm run isolation:check -- --stage live` 와 점검 목록이 한 벌이다(§2-D).
자사몰 주문 한 건을 브라우저 없이 끝까지 보려면 스택이 뜬 뒤 `npm run seed:order-path:local`(상품 준비, 멱등)·`npm run order:place:local -- --count N`(주문 → 부천 상자·예약까지, 끝에 상자 id) 을 쓴다(§2-E). 로컬 스택의 송장은 start-all 이 띄우는 가짜 한진(`scripts/local/hanjin-stub.ts`)이 준다 — 실제 한진은 `E2E_HANJIN=real` 일 때만 부른다.

앱↔`.env`↔포트 목록은 **`scripts/local/e2e-env-map.sh` 한 곳**이 정본이고 세 스크립트(+ 격리 실측)가 그걸 source 한다.
앱을 늘리면 거기만 고칠 것 — 이 표가 산문으로만 있던 동안 문서 두 벌이 6개/11개로 갈렸고
`start-all.sh` 는 또 다른 집합을 띄웠다. 배경·함정은 `docs/local-e2e-environment.md`.

### Building
```bash
npm run build               # Build all NestJS apps
nest build <app-name>       # Build specific app
npm run build:admin-web     # Build admin Next.js app
```

### Testing
```bash
npm run test                         # All unit tests (Jest)
npm run test:watch                   # Watch mode
npm run test:cov                     # Coverage
jest --testPathPattern=<pattern>     # Run specific test files

# Per-service test commands
npm run test:user-service
npm run test:membership              # Membership e2e/itdoc
npm run test:payment                 # Payment-related tests
```

### Database (Drizzle)
Each service has its own schema and drizzle config. Workflow: edit `schema.ts` → generate SQL migration → migrate is applied by `db:setup` (dev) 또는 사람이 `sst deploy` 와 짝지어 부르는 `db:migrate` (배포). **autodeploy 는 없다** — ADR-0005 §4 가 도입을 보류했다. drizzle 서비스는 container 자체 migration 도 없으므로, `db:migrate` 호출이 deploy 절차에서 누락되지 않게 하는 건 운영자 책임이다 (Medusa 만 예외로 container CMD 가 자체 migrate 를 부른다).
```bash
# Generate a new migration from current schema.ts (--name is required)
npm run db:generate:core -- --name <kebab-description>
npm run db:generate:wallet -- --name <kebab-description>
npm run db:generate:user-service -- --name <kebab-description>
npm run db:generate:notification -- --name <kebab-description>
npm run db:generate:channel-adapter -- --name <kebab-description>
npm run db:generate:analytics -- --name <kebab-description>
npm run db:generate:file-service -- --name <kebab-description>
npm run db:generate:ugc-service -- --name <kebab-description>
npm run db:generate:membership -- --name <kebab-description>
npm run db:generate:ai -- --name <kebab-description>

# Dev 머신에서 마이그레이션 적용 (인터랙티브). 한 명령에 bootstrap → migrate → seed 가 묶여있음.
npm run db:setup -- --stage dev --deployment lcnine-services
# user-service is owned by the lcnine-auth deployment:
npm run db:setup -- --stage dev --deployment lcnine-auth
```

core 참조 시드는 두 그룹이다(`scripts/seeding/lib/seed-groups.ts`): `baseline`(모든 테넌트 — 보충 기본값·등급 규칙, core 밖 서비스 시드) 과 `baseline-tenant-1`(기존 core DB 전용 — 부천·중국 창고·구역·창고 설정, 자사몰 판매채널). `db:setup` 은 그룹을 하나만 고르므로 기존 core DB 를 처음 채울 땐 두 번 돌려 둘 다 고른다. core 부팅은 창고를 만들지 않는다. `db:seed:ref` 는 둘 다 돈다.

core 는 테넌트마다 논리 DB 가 따로라, `db:bootstrap`·`db:migrate`·`db:seed:ref`·`deploy:preflight` 는 레지스트리의 core 한 줄을 **테넌트 목록(SSM `/lcnine-auth/<stage>/tenant-list`)의 테넌트마다** 펼친다(`scripts/seeding/lib/tenant-registry.ts`). 이름 규칙(`core_*`)으로 테넌트를 찾지 않는다. 목록에 아직 없는 준비 중 테넌트는 `--tenant <slug>` 로만 지목하고(그 core DB 하나만, 목록 밖이면 `core_<slug>`), 테넌트 1 전용 갈래는 레지스트리의 기존 core DB 에만 들어간다. preflight 는 테넌트 DB 사이 마이그 버전이 다르면 1, 목록 밖 `core_*` DB 는 경고만 한다.

`db:setup` 은 **interactive dev 전용 wrapper** 다 — `--yes` / `--non-interactive` 거부, `--stage live` / `SST_STAGE=live` 거부. 비대화식·배포 경로에선 분리된 4개 명령을 *직접* 호출 (ADR-0005 §3):

```bash
npm run db:bootstrap  -- --stage <stage> --deployment <name> --yes  # 누락된 logical DB 생성
npm run db:migrate    -- --stage <stage> --deployment <name> --yes  # drizzle-kit migrate
npm run db:seed:ref   -- --stage <stage> --deployment <name> --yes  # 비-demo 그룹 reference seed
npm run db:seed:demo  -- --stage <stage> --deployment <name> --yes  # demo- prefix 그룹 (live 거부)
```

`drizzle-kit push` is intentionally not used — see `docs/adr/0005-drizzle-migration-and-autodeploy.md`.

**Daily cycle for a schema change:**
1. Edit `schema.ts` (or the file referenced by that service's `drizzle.config.ts`).
2. `npm run db:generate:<svc> -- --name <kebab-description>` — name describes intent (`add-foo-column`, `drop-deprecated-bar`), not auto-generated nonsense.
3. Review the generated SQL in `apps/<svc>/drizzle/<timestamp>_*.sql`. If it looks wrong, `git rm` it and fix `schema.ts` before regenerating — never hand-edit a generated migration that's already been applied.
4. `npm run db:setup -- --stage dev --deployment lcnine-services` to apply locally (인터랙티브 — 시드 그룹 선택 등 prompt 응답).
5. Commit `schema.ts` + the new `drizzle/<timestamp>_*.sql` + `drizzle/meta/` updates **in a single commit**. Splitting them desynchronizes other people's checkouts.

**Medusa schema 적용**: Medusa container 가 부팅 시 자체 `medusa db:migrate --execute-safe-links` 를 부른다 (Dockerfile CMD). 즉 `sst deploy` 가 새 Medusa task 를 띄우면 schema migration + module link sync 가 자동 적용. drizzle 서비스들은 자체 migration 없이 사람이 `db:migrate` 를 명시 호출.

**After pulling someone else's schema change:** rerun the `db:setup` line — Phase 2 applies new migrations only and skips already-applied ones.

**Rename caveat:** `drizzle-kit generate` cannot detect column/table renames automatically — it emits `DROP` + `ADD` (data loss). When you intend a rename, drizzle-kit prompts interactively on generate; this means **generate must run on a dev machine, never in CI**. Migrate (applying SQL) is non-interactive and safe to automate.

**Destructive changes — expand-contract 컨벤션 (ADR-0005 §5):** column drop / rename / type narrow / NOT NULL 추가 등 *destructive* schema 변경은 코드 변경과 같은 PR 에 묶지 않는다. 대신 phase 별 PR 분할:

- **새 추가 (column/table/index/NULLABLE FK)** → 1 PR (코드 변경과 같이 가능)
- **Column drop** → 2 PR: (1) 코드에서 사용 중단 (2) `DROP COLUMN`
- **Rename / type narrow / NOT NULL 추가** → 3 PR: (1) 새 컬럼 + dual write (2) backfill + read 전환 (3) 옛 컬럼 drop

**PR 사이에 deploy 가 끝나야 한다** — PR #1 머지 직후 PR #2 머지를 연속으로 해버리면 한 deploy 안에 두 phase 가 묶여 컨벤션 무력화. 적어도 한 번의 deploy 완료가 PR 사이에 필요.

**Contract phase 는 `sst deploy → migrate` 순서가 막는다** — 옛 task 가 destructive migration 을 만나는 사고 방지. autodeploy 가 없으므로 이 순서는 자동이 아니라 *운영자가 지키는 규율*이다 (ADR-0005 §5).

**Expand phase 는 순서가 반대다: `migrate → deploy`.** "additive 만 expand" 컨벤션은 *새 schema 가 옛 코드를 안 깨는 것*만 보장하지, 그 반대 (새 코드가 옛 schema 를 만나는 것) 는 보장하지 않는다. 새 컬럼을 읽고 쓰는 코드가 컬럼보다 먼저 뜨면 깨진다. migrate 를 먼저 돌리면 rolling 중 옛 task 는 nullable 추가 컬럼을 무시하므로 안전하다. 두 phase 의 순서를 반대로 적용하지 말 것 — 어느 phase 인지 먼저 확인한다.

**배포는 여러 PR 을 모아 한 번에 한다(2026-10-18).** `sst deploy` 는 develop 전체를 싣기 때문에, 내 PR 에 마이그가 없어도 남의 PR 마이그가 함께 실린다(2026-10-10 장애). 배포 직전에 `npm run deploy:preflight -- --stage live` 를 돌린다. 두 배포(services·auth)의 대기 마이그를 라이브 적용 이력과 비교해 expand/contract 순서를 정하고, 이벤트 계약·Medusa 마이그 변경과 #1016 의 체크 안 된 배포 줄을 보여 준다. expand 와 contract 가 섞였거나 drizzle 가 영영 건너뛸 마이그(더 늦게 만든 마이그가 먼저 배포된 경우)가 있으면 1 로 끝난다. 빌드 머신도 본다 — x86 이면 arm64 에뮬레이터(binfmt, 재부팅하면 풀린다)가 없을 때 1 로 끝나고, 컨테이너 빌드 동시성(`SST_BUILD_CONCURRENCY_CONTAINER`, SST 기본 1)은 가용 메모리에 맞춘 배포 명령을 준다. 동시성은 sst 를 띄울 셸의 환경변수로만 먹으므로 그 명령을 같은 셸에서 그대로 쓴다. 배포가 끝나면 `--mark-deployed` 를 붙여 다시 돌린다. ECS 롤아웃과 대기 마이그 0 을 확인한 뒤, 점검이 기록한 커밋에 `deploy/<stage>/<KST 시각>` 태그를 찍는다. 이 태그가 다음 점검의 기준점이다. 테넌트가 둘 이상이면 끝에 격리 실측 읽기 전용 명령(`npm run isolation:check -- --stage live`)을 알려 준다. 터널(`npx sst tunnel --stage live`)이 떠 있어야 한다.

### Adding New Microservices/Libraries
```bash
nest g app <name>    # New microservice
nest g lib <name>    # New shared library
```
Never create new apps/libs by hand — always use the CLI.

설치된 `@nestjs/cli` 11.0.17 은 `nest-cli.json` 의 `defaultLibraryPrefix` 를 읽지 않으므로 `nest g lib <name> --prefix @app --no-spec` 처럼 prefix 를 명시해야 한다 (2026-09-10 실측).

### Code Quality
```bash
npm run lint      # ESLint with auto-fix
npm run format    # Prettier
```

### 검증 게이트

```bash
npm run type-check   # tsc --noEmit, spec 포함. 에러 0 이 기준선이다
npx jest             # 전체 유닛 테스트. 실패 0 이 기준선이다
```

두 명령 모두 **0 이 정상**이다. PR 에서 `.github/workflows/verification-gates.yml`
이 자동으로 돌며 차단한다. "develop 도 원래 깨져 있으니 괜찮다"는 식으로 기준선을
비교하는 절차는 더 이상 필요 없다 — 빨간 건 이 PR 이 만든 것이다.

**왜 빌드만으로는 부족한가:** `nest build` 는 `tsconfig.build.json` 이
`**/*spec.ts` 를 제외하므로 spec 타입 에러를 못 잡는다. `jest` 도
`tsconfig.jest.json` 의 `isolatedModules: true` 때문에 ts-jest 가 transpile-only 로
동작해 타입을 아예 검사하지 않는다. **spec 의 타입을 지키는 건 `type-check` 뿐이다.**

**jest 설정의 무시 패턴은 정규식이다.** `modulePathIgnorePatterns` /
`testPathIgnorePatterns` 에 `<rootDir>` 를 쓰면 치환 결과에 정규식 메타문자가 섞일 수
있다 — 이 저장소의 워크트리는 `.claude/worktrees/feat+foo` 꼴이라 `+` 가 수량자로
해석돼 패턴이 **조용히 안 걸렸다** (워크트리에서 jest 를 돌리면 `apps/medusa` spec 이
딸려 들어와 실패가 17건 늘었다). `<rootDir>` 없는 부분일치 패턴으로 쓸 것.

**jest 는 UTC 로 뜬다.** `scripts/jest/global-setup.js` 가 워커 fork 전에
`process.env.TZ` 를 `UTC` 로 박는다. 라이브(ECS/Lambda)와 CI 러너가 UTC 인데 개발 머신만
`Asia/Seoul` 이라, `toZonedTime` 처럼 **런타임 TZ 에 상대적인** 코드의 버그가 로컬에서만
사라지는 일이 있었다 (#724 발견 ⑪ — 당일 입고 취소가 라이브에서만 400). 스펙 파일 안에서
`process.env.TZ` 를 바꾸는 것은 이미 늦으니 그러지 말 것. TZ 견고성을 일부러 확인할 때만
셸에서 `TZ=America/New_York npx jest …` 처럼 넘기면 되고(명시한 값이 우선한다), 그때는
`scripts/jest/tz-is-utc.spec.ts` 하나가 빨간 게 정상이다.

**테스트를 쓰거나 고치거나 지우기 전에 `docs/testing/principles.md` 를 읽는다.** 줄 번호·전체 개수·공식 복사처럼 코드의
생김새에 묶인 검사를 쓰지 않고, 깨진 테스트는 원인 커밋을 찾은 뒤 고치고, 새 테스트는 어느 CI 가 돌리는지 확인한다.
아직 CI 가 돌리지 않는 테스트 목록과 앱 하나를 정리하는 순서도 거기 있다.

프론트·통합·외부환경 테스트는 별도 명령이다:

```bash
npm run test:admin-web            # admin-web 전용
(cd native/warehouse-app && npx tsc -b && npx vitest run)  # warehouse-app — native/warehouse-app/** 변경 PR 에 warehouse-app-gates.yml 이 돈다
npm run test:user-service         # user-service 전용 config
npm run test:membership           # itdoc (전용 config)
npm run test:core:integration:local  # core·libs DB 스펙, 파일마다 새 DB — PR 에 core-db-tests.yml 이 돈다
npm run test:membership:integration    # membership DB 스펙, 위와 같은 방식 — 아래 둘과 함께 PR 에 app-db-tests.yml 이 돈다
npm run test:user-service:integration:local
npm run test:wallet:integration:local
(cd web/almondyoung-storefront && npx vitest run)  # 스토어프론트 — 변경 PR 에 storefront-unit.yml 이 돈다
scripts/local/run-medusa-integration.sh            # medusa HTTP 통합 (실 DB+redis)
scripts/local/run-medusa-integration.sh --modules  # medusa 모듈 통합
```

DB 를 요구하는 통합 스펙은 `describeIfDb` / `REQUIRE_*_DB=1` 가드로 기본 실행에서
자동 skip 된다. 새 통합 스펙도 이 컨벤션을 따를 것 — 가드 없이 두면 기본 게이트가
빨개진다.

**스펙 안에서 `dotenv.config()` 를 부르지 말 것.** 가드는 `process.env.DATABASE_URL` 을
읽는데, 스펙이 자기 `.env` 를 스스로 채우면 그 가드가 무력화되고 **파일이 스스로 기본
게이트에 들어온다.** `.env` 는 바깥에서 주입한다 (`dotenv -e apps/<svc>/.env -- jest …`).
#793 이 정확히 이거였다: membership 통합 스펙 2개가 `dotenv.config()` 로 자기를 켜서,
`apps/membership/.env` 가 있는 사람(= 로컬 개발 세팅을 한 사람 전원)에게만 `npx jest` 가
**항상** 21건 빨갰다 — 두 스펙이 같은 물리 DB 를 병렬 워커에서 두고 다퉜기 때문이다.
CI 는 `.env` 가 없어 조용했으니 게이트가 못 잡았다. `scripts/jest/no-self-loaded-env-in-specs.spec.ts`
가 이걸 지킨다.

**같은 물리 DB 를 쓰는 통합 스펙끼리는 병렬이 안전하지 않다.** 이 저장소의 통합 스펙은
`delete(schema.x)` 를 WHERE 없이 부르고 `tiers.code` 같은 전역 unique 값을 쓴다 — 스위트
고유 값을 쓰는 것만으로는 부족하다(WHERE 없는 DELETE 가 그대로 남는다). 그래서 전용
실행 명령은 **`--runInBand` 를 고정한다.** core·libs·membership·user-service·wallet 스펙은 예외다 — `scripts/test/db-tests.sh` 가 파일마다 새 DB 를 준다.

**`apps/medusa` 통합 스펙은 `npm run test:integration:*` 를 직접 부르면 안 된다.**
`@medusajs/test-utils` 는 `DATABASE_URL` 이 아니라 `DB_HOST`/`DB_PORT`/`DB_USERNAME`/`DB_PASSWORD`
를 읽어서, 직접 부르면 원인과 무관해 보이는
`SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string` 으로 전 스펙이 죽는다.
위 래퍼 스크립트가 `.env` 의 `DATABASE_URL` 에서 그 넷을 파생시켜 넘긴다 —
자세한 건 `docs/local-dev.md` §6.

**postgres 와 redis 가 «둘 다» 떠 있어야 한다.** `medusa-config.js` 에서 `TEST_TYPE` 으로
in-memory 로 갈리는 것은 `event_bus` 하나뿐이고 `cache-redis`·`caching-redis`·
`workflow-engine-redis`·`locking-redis` 는 테스트에서도 실제 접속한다(2026-09-03 실측:
redis 없이 돌리면 앱 부팅 단계에서 스펙이 실패한다).

CI 는 `medusa-unit-tests.yml` 의 `integration` job 이 두 스펙 묶음을 모두 돌린다 —
postgres + redis service 를 띄우고 `DB_*`·`REDIS_URL` 을 넘긴다. `apps/medusa/**` 변경 PR 에만
붙는다.

## Architecture

### Layer Architecture (All Services)

```
Controller → Service → Reader/Manager → Repository
```

**Rules (always apply):**
- **Controller**: HTTP/WebSocket handling, DTO validation, auth guards. Never calls Repository directly. **No try/catch for error-to-status mapping** — the global filter handles it.
- **Service (Port)**: 2-3 lines, expresses business flow only. No validation logic. Throws domain exceptions from `@app/shared` on failure. Never imports `HttpException`, drizzle-orm, or Express types.
- **Reader/Manager/Creator (Implementation)**: All validation, business logic, and DB access lives here.
  - `xxx.reader.ts` — data queries (sits between Service and Repository)
  - `xxx.manager.ts` — validation + business logic + DB writes
  - `xxx.creator.ts` — entity creation
- **Repository**: One per domain (not per table). DB access, external API calls, Kafka. Injects `DbService<typeof schema>`.

**Error handling:**

Services throw domain exceptions from `@app/shared` — these are NOT `HttpException` and do not couple to Nest HTTP types:
```typescript
import { NotFoundError, BadRequestError, ConflictError } from '@app/shared';

// Not found
throw new NotFoundError(`Category not found: ${id}`);   // → 404
// Bad input
throw new BadRequestError('Category name is required'); // → 400
// Conflict
throw new ConflictError('Cannot delete: channels exist'); // → 409
// Truly unexpected internal error — becomes 500
throw new Error('DB returned empty result after insert');
```

`GlobalExceptionFilter` (`libs/shared/src/filters/http-exception.filter.ts`) maps `ApplicationException` subclasses to the correct HTTP status automatically.

Controllers only throw Nest exceptions for **input validation at the controller boundary** (e.g., missing query params), and do not wrap service calls in try/catch:
```typescript
// Controller input guard — OK
if (!warehouseId) throw new BadRequestException('warehouseId is required');

// Simple delegation — no try/catch needed
return this.service.doSomething(dto);
```

### Database Layer

- **ORM**: Drizzle ORM with `postgres.js`
- **Pattern**: Each service exports its schema object and `DbService<typeof schema>` is injected via `@InjectTypedDb<typeof schema>()`
- **Schema files**: `apps/<service>/src/schema.ts` or `apps/<service>/database/schemas/<name>-schema.ts`
- **Drizzle types**: Use `InferSelectModel`/`InferInsertModel` for types; define in a `types.ts` alongside schema
- **All table definitions** go in one `schema.ts` per service; snake_case table/column names, camelCase TypeScript exports

### Inventory (구 WMS) Rules

Inventory 모듈은 **append-only 원장**으로 재고를 관리한다 (apps/core/src/modules/inventory):
- `stock_events` — immutable transition log (source of truth). `transition_type`: `RECEIVE`, `SHIP`, `MOVE`, `SCRAP`, `ADJUST_UP`, `ADJUST_DOWN` (+`MARK_DEFECT`/`REWORK_GOOD` 는 DEAD, producer 0)
- `stock_ledgers` — grain 별 현재 잔량, optimistic locking (`version` field)
- `stock_summary_view` — `stock_ledgers` 실시간 집계 **Postgres VIEW** (테이블 아님)
- **예약은 원장 이벤트가 아니다.** `stock_reservations` 행 상태 전이(`confirmed` → `released`)로 다루며, 예약 대상은 상자 라인(`targetType='SHIPMENT_LINE'`)이다. 가용재고 = ON_HAND 원장 합 − confirmed 예약 합.

**Transaction Propagation** (strict rule — see `docs/adr/0025-single-transaction-runner.md`):
```typescript
// Per-BC tx type, derived once via TxFor and named per BC. Import from the BC's
// canonical home — DbTx from inventory.schema, DbTransaction from catalog.types, etc.
// Never re-declare a local `type Tx = Parameters<...>` and never add a per-class inTx helper.
import { DbTx, inventoryTables, inventorySchema } from 'apps/core/src/modules/inventory/schema/inventory.schema';

// Use the single runner on the injected DbService — NOT a per-class inTx helper.
async createFoo(dto: CreateFooDto, tx?: DbTx) {
  return this.dbService.run(async (trx) => {   // trx: DbTx inferred from DbService<S>
    // Use trx inside, never this.db
    await this.otherService.doThing(trx);      // propagate!
  }, tx);
}

// Public methods: tx?: DbTx as last param. Private helpers: tx: DbTx required.
private async loadFoo(tx: DbTx, id: string) { ... }
```

Cross-BC **seam** services (those that legitimately span schemas, e.g. `ProductSellableQuantityService`) declare the wider `DbService<MergedSchema>` and accept `tx?: AnyTx`, narrowing once with `tx as TxFor<MergedSchema>` where they call `run`. `DbService<MergedSchema>` is the marker of a cross-BC service and must stay a short, reviewable list. Do **not** re-introduce per-class `inTx` helpers or `asTx(tx as unknown)` casts. `TxFor`, `AnyTx`, and `DbService.run` live in `@app/db`.

**Inventory Query Rules:**
- Prohibited: `db.query.*`, `with` relations, `any`/`as` casting
- Required: `trx.select().from().innerJoin().where().orderBy()` with Drizzle operators
- DB injection: `@InjectTypedDb<typeof inventorySchema>()`, never `@Inject('DB')`
- No `@ApiProperty({ type: 'object' })` — always define nested DTOs as separate classes

### Type Safety
- No `any` or `as` casting without documented justification and team approval
- Nullable normalization: `string ?? ''`, `number ?? 0`, `date ?? undefined`
- Use only enum values defined in schema

### 라우트 권한 선언 (`@app/authorization`, ADR-0048)

새 HTTP 라우트는 반드시 넷 중 하나를 단다: `@Public`/`@InternalOnly`/`@OptionalAuth` · `@StoreRoute`(고객) ·
`@KeyAuthRoute`(wallet 머천트 키) · `@RequirePermission('영역.대상.행동')`. 없으면 `route-classification.spec.ts`
가 빨갛다. 권한 키는 `libs/authorization/src/permissions/permission-catalog.ts` 에만 있다 — 새 키는 거기에 추가하고
`grantOnFirstRegistration` 에 «오늘 그 기능을 쓰는 역할»을 적는다((키, 역할)마다 한 번만 부여된다 — 첫 등록 때 없던 역할은 생긴 뒤 다음 부팅에 받고, 회수하면 다시 주지 않는다. 관리자 화면이 만든 같은 이름의 역할은 받지 않는다).
코드는 역할 이름이 아니라 권한만 본다.

관리자 화면(admin-web)도 역할 이름이 아니라 권한으로 판정한다. 새 페이지는 `RouteGuard screen="<경로>"` 를 달고
`apps/admin-web/src/lib/auth/screen-access.ts` 에 경로 권한을 적는다(없으면 `screen-access.gate.spec.ts` 가 빨갛다).
Medusa 를 새로 부르면 `medusa-permissions.ts` 에 경로를 더한다(`medusa-coverage.spec.ts`). 새 뮤테이션 훅은
`useX.permission` 을 선언하고, 그 동작을 부르는 화면은 `run={useX}` 로 판정한다(없으면 `mutation-guard.gate.spec.ts` 가
빨갛다). admin-web 과 물류앱은 권한 목록을 `@permission-catalog` 별칭으로 원본 그대로 가져오므로 `libs/authorization/src/permissions` 는 폴더 밖을 import 하지 않는다(물류앱 403 안내가 권한 이름을 여기서 찾는다).

고객 개인정보(이름·연락처·이메일·주소·계좌)를 응답하는 새 관리자 라우트는 `@PiiResponse` 로 가릴 경로와 대상 식별자 경로를
선언하고 `scripts/security/pii-routes.ts` 에 한 줄 더한다(없으면 `pii-routes.spec.ts` 가 빨갛다). 선언을 처음 다는 앱은 루트 모듈의
다른 전역 인터셉터보다 앞에 `...piiMaskingProviders(...)` 를 펼친다(`permission-wiring.spec.ts`). 원문이 나간 응답마다
접속기록이 남고 기록을 못 남기면 가린 값이 나간다 — 규칙은 ADR-0048 §29~36.
고객 개인정보를 부르는 관리자 화면(admin-web 페이지)은 `apps/admin-web/src/lib/pii/pii-screens.ts` 의 `PII_SCREENS` 에 표시를 단다. 개인정보를 그리지 않는 화면이면 `PII_SCREEN_NOT_SHOWN` 에 사유와 함께 적는다(둘 다 없으면 `pii-screens.gate.spec.ts` 가 빨갛다). 표시의 `reveal`·`opens`·`recipientCoversAll` 은 그 화면이 닿는 경로로 정해진다 — `@PiiResponse` 의 `reveal: true`·받는 분 권한 선언은 `pii-routes.ts` 의 `PII_REVEAL_ROUTES`·`PII_RECIPIENT_ROUTES` 와 맞아야 하고, 화면 게이트가 그 두 목록으로 표시를 검사한다.

역할·권한·부여·운영자를 바꾸는 코드는 user-service `iam` 의 Manager 를 거친다 — 권한 상승 방지·시스템 역할·자기 자신·
마지막 플랫폼 운영자·계정의 테넌트가 아닌 테넌트 부여 거절 규칙과 변경 이력이 거기서 같은 트랜잭션으로 묶인다(ADR-0048 §24~28·§42·§47, ADR-0056). 새 권한을 추가할 때 같은 대상의
`.read` 가 없으면 `requires` 나 `standalone` 을 적는다(`permission-dependencies.spec.ts` 가 빨갛다).

권한 라우트는 언제나 `PermissionGuard` 가 결정한다 — 스위치는 없고, 되돌리기는 직전 `deploy/<stage>/…` 태그 커밋을 코드·배포 설정째 재배포한다(이미지만 돌리면 옛 가드가 판정한다, ADR-0048 §37~39).
본문 조건·핸들러 안의 판정은 `PermissionCheckpoints.check`/`checkRoute` 로 권한만 보고 쓴다. 옛 가드(`RolesGuard`·스코프 가드)는
존재하지 않는다 — 고객 셀프서비스는 `@StoreRoute` 와 토큰 사용자로 판정한다. 개인정보 원문을 본문으로
받는 새 쓰기 라우트는 `@PiiWrite` 와 `PII_WRITE_ROUTES` 한 줄을 더한다(없으면 `pii-write-routes.spec.ts` 가 빨갛다).

### 크론 (`@app/cron-once`)

앱의 크론은 `@nestjs/schedule` 의 `@Cron` 이 아니라 **`@CronOnce(expr, { name })`** 를 쓴다 (ADR-0036, #821).
ECS 태스크가 겹쳐도(롤링 배포·`scaling.max > 1`) 한 주기가 클러스터 전체에서 한 번만 돌게, 앱 DB 의
`cron_runs(name, period_at)` PK 를 `INSERT … ON CONFLICT DO NOTHING` 으로 선점한다. `name` 은 필수·앱 내
유일이고, 앱 루트 모듈이 `CronOnceModule` 을 import 해야 한다 — 빠지면 크론이 **조용히 안 돈다**.

겹쳐도 안전하고 스케일아웃해야 하는 폴러(`lease_until` CAS 워커)만 `@Cron` 을 유지하고 바로 윗줄에
`// cron-overlap-safe: <근거>` 를 단다. `libs/cron-once/src/guards/cron-once-guard.spec.ts` 가 마커 없는
`@Cron`·이름 중복·모듈 누락을 막는다. 크론 목록은 `grep -rn "@CronOnce(\|@Cron(" apps/*/src --include=*.ts | grep -v '\.spec\.'`
로 도출한다. 로컬에서 겹침을 실측하려면 core 를 `PORT` 만 다르게 둘 띄우고 `cron_runs` 가 주기당 1행인지 본다.

### 멀티테넌트 — 테넌트에 닿는 코드를 고치기 전에 `docs/multi-tenancy.md`

여러 테넌트가 같은 인스턴스(core·RDS·Kafka·ALB)를 쓴다. 정본은 `docs/multi-tenancy.md`(흐름·앱별 모드·실수하기 쉬운 곳 41개·운영 절차)와 ADR 0051~0055.
- **기본 테넌트는 없다.** 맥락이 없으면 core 는 `TenantContextMissingError`, 소비 문은 DLQ, 공유 서비스는 403 이다. «없으면 테넌트 1» 폴백을 넣지 않는다.
- 요청 밖에서 core DB 에 닿는 코드는 `DbService.forEachDatabase` 안에서 돈다(크론·폴러·부팅 훅).
- 🔴 1 이 아닌 테넌트를 만든 뒤에는 전환 배포 ② 이전으로 되돌리지 않는다.
- 🔒 공개 레포다 — 테넌트 값(누구인지·slug·도메인·버킷·존 ID)을 코드·문서·이슈·PR·커밋에 적지 않는다. 예시는 `acme`·`tenant-2.example`.

### Events / Kafka (`@app/events`)
- Transactional outbox pattern for reliable event publishing
- Auto-DLQ support for failed consumers
- Graceful shutdown support; see `libs/events/docs/` for patterns
- 봉투 `metadata.tenantId` 는 라이브러리가 찍는다 — 생산 코드는 넘기지 않는다(넘겨도 덮어쓴다). 직접 발행은 CLS 맥락(`TENANT_CONTEXT_KEY`) → 앱 설정 T(`SERVED_TENANT_ID`), outbox 는 디스패처가 «행이 든 DB 의 테넌트»(`OUTBOX_TENANT_ID`, 없으면 T)로 나갈 때 찍는다. payload 에는 싣지 않는다(strict 토픽). 이벤트는 전부 테넌트 이벤트다 — 테넌트와 상관없이 문을 통과하는 «계정 이벤트» 선언은 없앴다(ADR-0056). 계정 변경·탈퇴·휴면·영구 삭제는 user-service 가 `inAccountTenant` 로 계정의 테넌트를 맥락에 세우고 낸다. **core 는 직접 발행하지 않는다** — 전부 `enqueue` (`core-no-direct-publish.spec.ts`)
- 소비 앱은 `startConsumer(app, { tenancy })` 로 테넌트 모드를 선언한다(기본값 없음, 빠지면 기동 거부): `per-message`(core·user-service·ai — 봉투의 테넌트를 맥락으로) / `served-tenant`(나머지 — `SERVED_TENANT_ID` 만 섬김). 핸들러 앞의 문(`libs/events/src/tenancy/event-tenant-gate.ts`)이 남의 테넌트 이벤트는 건너뛰고 세며, 테넌트 이벤트인데 테넌트가 없거나 목록에 없으면 `reject` 는 재시도 없이 DLQ·`warn` 은 경고 + 셈. 모드↔SST·로컬 T 배선은 `tenancy-wiring.spec.ts` 가 지킨다

### AI (`apps/ai`) — 스킬은 도구를 들고, 앱은 다른 서비스를 HTTP 로만 부른다

어시스턴트는 어느 프론트에도 붙을 수 있게 **독립 앱**이다 (admin-web 은 `/api/proxy/ai` 로 프록시만 한다).
이 앱은 도메인 DB 를 직접 읽지 않는다 — core·file-service 등은 **HTTP** 로 부르고, 인증은
**부른 사람의 쿠키/토큰을 그대로 전달**한다. 서비스 계정을 두면 어드민이 못 보는 것까지 도구가 본다.

- **스킬 하나 = 도구 정의 + 실행부 + 모델이 읽는 지시문.** `src/skills/registry.ts` 의 배열에 한 줄
  더하면 도구 목록도 시스템 프롬프트도 거기서 파생된다.
- **되돌리기 어려운 도구는 `destructive: true`.** 레지스트리가 `confirmed: true` 없이는 실행을 거부한다.
  프롬프트로만 막으면 모델이 그 문장을 무시하는 순간 상품이 지워진다 — 프롬프트는 규율이지 방어선이 아니다.
- **도구 정의는 provider 중립 형태**(`ToolDefinition`)로 둔다. 스킬이 특정 SDK 타입을 물면 모델을
  갈 때 스킬 전부를 고쳐야 한다. OpenAI/Anthropic 형식으로 옮기는 것은 러너 한 곳의 일이다.
- **대화 원본은 서버가 들고 있다.** 클라이언트가 통째로 되돌려주면 DB 사본과 갈리고, `tool_result`
  를 고쳐 보내면 모델이 그대로 믿는다. 브라우저는 `sessionId` 와 이번 발화만 보낸다.
- **집계는 DB/업스트림에서 끝내고 모델에게 산술을 시키지 않는다.** 원본 행을 그대로 주면 모델이
  수십~수백 행을 더하다 틀리고 토큰도 버린다. 합계·평균·건수를 묻는 도구는 완성된 숫자를 반환할 것.
- **지금이 언제인지는 시스템 프롬프트가 아니라 마지막 사용자 턴 뒤에 붙인다**(`chat-datetime.ts`).
  시스템 프롬프트는 캐시되는 접두사의 맨 앞이라, 매 요청 바뀌는 값을 거기 두면 캐시가 통째로 깨진다.
- **탈퇴 회원의 대화 파기는 감추기와 크론 두 걸음이다.** `user_id` 에 FK 가 없어 cascade 가 오지
  않는다. `UserPermanentDeleted` 를 받은 컨슈머가 `deleted_at` 만 찍고 30일 뒤
  `AssistantChatPurgeService` 가 지운다 — 그 30일이 잘못 감춘 것을 되돌릴 창이다.
- **Kafka 는 소비만 한다(발행 없음).** `KAFKA_BROKERS` 가 없으면 컨슈머를 안 띄우고 부팅한다 —
  브로커를 ai 의 기동 조건으로 만들지 않기 위해서다.

### Medusa (`apps/medusa`) — 확장은 소스가 아니라 문서에서 시작한다

`apps/medusa` 에서 「이걸 할 수 있나 / 얼마나 드나」를 판단하기 전에
**`https://docs.medusajs.com/llms.txt` 를 읽는다.** 카테고리별 URL 목록이라 필요한 페이지를 거기서 고른다.

설치된 `node_modules` 만 읽으면 *무엇이 있는지*는 알아도 **무엇이 «지원되는 확장점»인지는 모른다** —
훅은 코드로 보면 `createHook("name", …)` 한 줄이라 「여기로 들어오라」는 초대인지 내부 구현 디테일인지
구별되지 않는다. **역순도 성립하지 않는다**: 문서는 확장점은 알려줘도 *우리 호출 경로가 그걸 전부
지나가는지*는 안 알려준다. **문서로 확장점 목록 → 소스로 커버리지, 둘 다 필요하다.**

- **확장 권장 순서(문서):** 추가데이터(`additional_data`) → 워크플로 훅 → 커스텀 미들웨어 →
  이벤트 구독 → 라우트 **«복제»**(override 아님).
- **모듈 서비스 교체는 문서에 존재하지 않는다.** 그 결론이 나오면 **그 자체를 오답 신호로 볼 것.**
- **Medusa 기존 모듈 위에 새 기능을 얹으면 Medusa 안에 별도 모듈로 둔다.** 모듈 행이 정본이고 기본 엔터티(price list 등)와는
  링크로 잇는다. 한 동작은 라우트 하나 → 워크플로 하나로 원자 처리한다. **제목·이름을 식별자로 쓰지 않는다** — 이름이 겹치거나
  수정 중에 멈추면 짝이 갈린다. 바깥(admin-web·channel-adapter)이 Medusa 를 여러 번 순차로 불러 한 동작을 조립하면 중간에 멈춘
  상태가 그대로 남는다. 선례: `src/modules/time-sale` + `src/links/time-sale-price-list.ts` + `src/workflows/time-sale`.
- **코어 라우트 override 는 지양한다** — 코어 미들웨어(zod 검증)에 암묵 의존하게 되고, 업그레이드가
  그 매칭을 바꾸면 조용히 무검증이 된다. 다른 경로에 복제하면 원본이 그대로 남는다.
- **스토어프론트가 Medusa 에 새 `fields` 를 요청하면 `apps/medusa/src/api/store/field-selection.ts` 목록에도 더한다.** 스토어 API 는 이
  목록에 있는 필드만 돌려준다 — 빠뜨리면 오류 없이(200) 그 값만 비고, Medusa 로그에 `[store-fields]` 경고가 남는다. 경로는 정확히
  일치해야 한다(`items` 가 있어도 `items.x` 는 따로 적는다). 배포는 Medusa → 스토어프론트 순서다. Medusa 를 올릴 때는 코어의 허용 목록
  (`allowFields`, 2.21+)과 겹치는지 함께 검토한다.
- **문서에 없는 Medusa 내부(요청 객체의 내부 속성·`dist` 경로·문서에 없는 동작)에 기대면 `apps/medusa/docs/medusa-internal-dependencies.md` 에 한 줄을 더한다.** 무엇에 기대는지·왜·깨지면 어떻게 되는지·지키는 스펙을 적는다. Medusa 를 올릴 때 그 표의 스펙을 전부 돌린다.
- **워크플로 훅은 워크플로당 핸들러 하나뿐이다.** 중복 등록하면 부팅이 죽는다 —
  `apps/medusa/src/workflows/hooks/__tests__/no-duplicate-validate-hooks.unit.spec.ts` 가 이걸 지킨다.
  새 검증이 필요하면 **새 훅을 등록하지 말고 기존 핸들러 안에 함수를 더한다.**

2026-08-31 에 이 규칙이 없어서 비용을 **자릿수 단위로** 틀렸다(「모듈을 통째로 갈아끼워야 한다」 →
실제로는 비어 있는 공식 훅). 같은 이유로 워크플로 밖 쓰기가 만든 결함 하나를 오래 못 봤다.
경위는 이슈 #488 의 `A4` · `N7` · `N8`.

## Environment Variables
- `DATABASE_URL` — PostgreSQL connection string
- `PORT` — Service port
- Most services have `.env` files loaded via `dotenv-cli`

## Agent skills

### Issue tracker

Issues live on GitHub at `LCNINE/almondyoung-server`; use the `gh` CLI. See `docs/agents/issue-tracker.md`.

**이슈 본문에 «코드에서 도출되는 수치»를 적지 않는다 — 도출 명령이나 정본 파일을 적는다.**
그 수치를 바꾸는 PR 은 대개 그 이슈를 열어볼 이유가 없으므로, 적어 두면 반드시 갈린다.
관측 축이 이걸로 넷 다 틀렸다: #713·#708·#711·#704 가 스크레이프 대상을 「9개」로 적어 뒀는데
쿠폰 작업(#775)이 열 번째를 더했고, #708 이 제안한 알림 임계값 `< 9` 는 **Medusa 가 사라져도
울리지 않는 채로** 남았다. 처방은 「표를 코드로 옮기고 가드 스펙을 붙인다」 —
`libs/shared/src/observability/scrape-targets.ts`, `scripts/local/e2e-env-map.sh` 가 그 본이다.

같은 이유로 **다른 이슈의 열림/닫힘을 본문에 복제하지 않는다.** 상태는 트래커가 이미 들고 있다 —
트래킹 이슈는 sub-issue 로 엮고(`gh api repos/:owner/:repo/issues/<부모>/sub_issues -F sub_issue_id=<자식 id>`
— `-f` 는 문자열로 보내 422 가 난다. `<자식 id>` 는 이슈 «번호»가 아니라 `gh api repos/:owner/:repo/issues/<번호> --jq .id`
의 내부 id 다. 자식은 부모를 하나만 가질 수 있어, 이미 엮인 이슈를 다른 부모에 붙이면 422 다),
체크박스는 «이슈가 아닌 작업»(배포·라이브 실측)에만 쓴다. 그리고 **어떤 이슈의 산출물을 교정했으면
그 이슈 본문을 고친다** — 교정을 트래킹 이슈 코멘트에만 남기면 원본만 읽는 사람이 두 번 놓친다.

### Triage labels

Canonical defaults (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`CONTEXT.md` + `docs/adr/` at repo root; created lazily by `/grill-with-docs`). See `docs/agents/domain.md`.

### 멤버십 결제수단 수수료

효성 카드·토스 카드·효성 CMS·가상계좌의 실측 수수료, 월구독 결제수단 변천, 카드 재도입 근거는
`apps/membership/docs/결제수단_수수료_및_카드_재도입_근거.md`. 수수료를 물으면 시중 평균이 아니라 이 문서와 그 안의 조회법으로 답한다.

### 검색 0건 미취급 키워드 리포트

고객이 검색했는데 0건이었고 시중엔 파는 상품을 뽑아 소싱 후보 엑셀로 만든다.
`.claude/skills/search-zero-hit/` (실행 절차는 `scripts/ops/search-zero-hit/README.md`).
