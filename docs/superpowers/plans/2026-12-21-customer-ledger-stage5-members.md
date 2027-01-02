# 고객 장부 5단계 — 회원 짝짓기와 지우기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 자사몰 회원을 전화번호로 과거 주문의 고객 코드와 이어 한 고객으로 보이게 하고, 영구 삭제된 회원과 마지막 주문이 5년 지난 고객을 로컬 대응표에서 지운다.

**Architecture:** 번호를 만지는 일은 전부 로컬 파이썬(`scripts/ops/customer-ledger/local/`)이 하고 서버에는 「코드 ↔ 회원 id」만 올린다. 서버에 붙는 일(회원 번호 내려받기·지울 코드 목록 받기·짝 올리기)은 터널로 DB 에 직접 붙는 운영 스크립트(TS)다 — HTTP 경로와 권한은 새로 만들지 않는다. analytics 는 영구 삭제 이벤트에서 짝을 지우고 코드를 「지울 코드」 표에 적는다. 뷰 `ledger_lines_v` 는 바꾸지 않는다.

**Tech Stack:** Drizzle(analytics 스키마·마이그), NestJS 소비자, postgres.js 운영 스크립트(tsx), 파이썬 3 + `cryptography`(대응표), jest·unittest.

**Spec:** `docs/superpowers/specs/2026-12-20-customer-ledger-query-design.md` §6 «고객 키»·«지우기», §10 의 5번.

**사용자가 정한 것 (2026-12-21, 설계와 다르면 이쪽이 우선):**
- 회원 번호는 **터널로 user-service DB 를 직접 읽어** 받는다(설계의 «기존 개인정보 경로» 대신. 접속기록은 남지 않는다).
- 지우는 때는 **영구 삭제**(`UserPermanentDeleted`)다. 탈퇴(`UserDeleted`)는 건드리지 않는다.
- 한 번호를 쓰는 계정들은 **한 고객으로 합친다.** 넷 이상이 쓰는 번호는 짝짓지 않는다.

**계획을 쓰며 내가 정한 것 (검토 때 볼 것):**
- 지울 코드 목록은 HTTP 가 아니라 운영 스크립트가 낸다(1단계의 싣기와 같은 방식).
- 짝은 더하고 고치기만 한다 — 이번 파일에 없는 회원의 짝을 지우지 않는다(탈퇴 뒤 영구 삭제 전의 회원은 번호가 없어 파일에 안 나오지만 짝은 남아야 한다).
- 대응표에 「지운 표시」(코드 → 날짜)를 남긴다. 받은 주문 파일을 처음부터 다시 돌리는 것이 보충 절차라, 표시가 없으면 지운 사람이 다음 싣기에 되살아난다.
- 내려받는 회원은 그 테넌트의 탈퇴하지 않은 계정 전부다(직원 계정 포함 — 가를 기준이 번호에 없다).

## Global Constraints

- 공개 레포다. 고객 이름·번호·판매처 이름·테넌트 값을 코드·테스트·커밋·PR 에 적지 않는다. 테스트의 번호는 `01000000001` 꼴 지어낸 값만.
- `local/*.py` 는 서버·DB 에 붙지 않는다. 서버로 가는 파일(`links.csv`·지울 코드 파일)에는 이름·번호가 없다.
- 번호가 든 파일(`members.csv`)은 레포 밖에만 쓰고(0600), 읽은 스크립트가 지운다. 화면에는 건수만 찍는다.
- 운영 스크립트의 기본은 조회만, 쓰기는 `--apply`. 라이브에서 회원 번호를 읽는 `export-members.ts` 실행은 **사용자가 직접** 한다(에이전트의 그 조회는 자동 점검이 막는다).
- 고객 코드 모양: `^C-[A-Z2-7]{12}$`. 번호 공유 상한: 같은 코드의 계정이 **4 이상**이면 제외(`SHARED_LIMIT = 4`).
- 5년 = 과거 줄의 마지막 `ordered_on` < 한국 날짜의 오늘 − 5년.
- 기본 테넌트는 없다 — `export-members.ts` 의 `--tenant` 는 필수다.
- 계층 규칙·`any`/`as` 금지·도메인 예외는 루트 `CLAUDE.md` 대로. 통합 스펙은 `describeIfDb`(`DATABASE_URL`) 가드, 스펙 안에서 `dotenv.config()` 금지.
- jest 는 경로로 좁혀 돌린다(`--runInBand`). 워크트리 폴더 이름에 `ledger-query` 가 있어 그 글자만의 패턴은 저장소 전체를 돌린다. 전체 jest 는 `--maxWorkers=2`.
- 마이그는 스크래치 analytics DB 에 먼저 적용해 본다. 배포 순서는 `migrate → deploy`.

## Review Focus

1. 영구 삭제된 회원과 **같은 코드를 쓰는 다른 회원이 남아 있으면** 코드를 지울 목록에 적지 않는다 — 산 회원의 연락처가 지워지면 안 된다. (Task 2)
2. 정리한 뒤 **옛 주문 파일을 다시 `prepare.py` 로 돌려도** 지운 사람이 대응표에 되살아나지 않는다. 지운 날 뒤의 새 주문은 되살린다. (Task 4)
3. **4단계까지 만든 대응표 파일**(지운 표시 칸이 없는 옛 모양)이 그대로 열린다. (Task 4)
4. 같은 번호를 **넷 이상**이 쓰면 짝도 대응표도 만들지 않는다. 셋까지는 한 코드로 합친다. (Task 6·7)
5. **다른 대응표로 만든 `links.csv`** 는 올리기 전에 거절한다 — 올라가면 모든 회원이 엉뚱한 코드에 붙는다. (Task 7)
6. 삭제 이벤트가 **두 번 와도** 결과가 같다. (Task 2)

## File Structure

| 파일 | 책임 |
|---|---|
| `apps/analytics/src/schema.ts` (수정) | 짝 표 기본 키를 회원 id 로, `ledger_forgotten_codes` 추가 |
| `apps/analytics/drizzle/<ts>_ledger-links-by-member.sql` (생성) | 위 마이그 |
| `apps/analytics/src/datasets/customer-ledger/ledger-customer-link.repository.ts` (신규) | 회원의 짝 지우고 코드 잊기 |
| `apps/analytics/src/datasets/customer-purchases/user-deletion-events.consumer.ts` (수정) | 영구 삭제 때 위를 부른다 |
| `scripts/ops/customer-ledger/forget-codes.ts` · `forget-list.ts` (신규) | 지울 코드 고르기(쿼리·합치기) · 파일로 내기 |
| `scripts/ops/customer-ledger/export-members.ts` (신규) | user-service DB → `members.csv`(레포 밖) |
| `scripts/ops/customer-ledger/ledger-link-rules.ts` · `upsert-links.ts` · `load-links.ts` (신규) | 짝 파일 검사·계획 · 넣기 · 명령 |
| `scripts/ops/customer-ledger/local/vault.py` (수정) | 지운 표시, `forget`, `put_member` |
| `scripts/ops/customer-ledger/local/forget.py` (신규) | 지울 코드 파일 읽기·대응표 정리 |
| `scripts/ops/customer-ledger/local/link_members.py` (신규) | 회원 번호 → 코드, 대응표에 회원 추가, `links.csv` |
| `scripts/ops/customer-ledger/local/prepare.py` (수정) | 시작할 때 정리 먼저 |
| `scripts/ops/customer-ledger/README.md` (수정) | 짝짓기·정리 절차, 배포 |

파일 세 개의 모양(전부 UTF-8, 머리글 한 줄, `\n`):
- 지울 코드: `customer_code,forget_on,reason` — `forget_on` 은 `YYYY-MM-DD`, `reason` 은 `member-deleted` | `five-years`.
- 회원: `user_id,name,phone` — 개인정보.
- 짝: `customer_code,user_id`.

---

### Task 1: 짝 표를 회원 기준으로, 지울 코드 표 추가

**Files:**
- Modify: `apps/analytics/src/schema.ts` (`ledgerCustomerLinks` 정의, `analyticsSchema` 목록)
- Create: `apps/analytics/drizzle/<timestamp>_ledger-links-by-member.sql` + `drizzle/meta/`
- Test: `apps/analytics/src/datasets/customer-ledger/ledger-lines-view.integration.spec.ts`

**Interfaces:**
- Produces:
  - `ledgerCustomerLinks` — `userId varchar(255) PK`, `customerCode varchar(16) not null`, `createdAt`. 색인 `idx_ledger_customer_links_code (customer_code)`. `user_id` 의 unique 제약은 없앤다(PK 가 대신한다).
  - `ledgerForgottenCodes` (`ledger_forgotten_codes`) — `customerCode varchar(16) PK`, `forgottenAt timestamp not null default now()`. `analyticsSchema` 에 더한다.
  - 뷰 `ledger_lines_v` 는 글자 그대로 둔다.

- [ ] **Step 1: 실패하는 테스트** — 뷰 통합 스펙에 회원 `u3` 을 더한다: 같은 `code` 로 짝을 하나 더 넣고(`{ customerCode: code, userId: u3 }`), `u3` 의 자사몰 주문 `m5`(줄 금액 1200) 하나를 넣는다. 정리(`afterAll`)에 `m5` 를 더한다.

```ts
it('한 코드를 가리키는 회원이 둘이면 두 회원의 자사몰 주문이 그 코드 한 고객으로 읽힌다', async () => {
  const rows = await db.select().from(ledgerLinesView).where(eq(ledgerLinesView.orderKey, `mall:${m5}`));
  expect(rows.map((row) => row.customerKey)).toEqual([code]);
});
```

- [ ] **Step 2: 실패 확인** — `DATABASE_URL=<스크래치 analytics DB> npx jest --runInBand apps/analytics/src/datasets/customer-ledger/` → 짝을 넣는 `beforeAll` 이 `ledger_customer_links_pkey` 중복으로 실패.

- [ ] **Step 3: `schema.ts` 를 위 Interfaces 대로 고치고 마이그 생성** — `npm run db:generate:analytics -- --name ledger-links-by-member`.

- [ ] **Step 4: 생성된 SQL 을 읽고 한 줄 고친다** — drizzle-kit 은 기본 키를 바꿀 때 옛 키를 지우는 문장을 주석으로만 남긴다. 그 주석을 실제 문장으로 바꾼다(새 `ADD PRIMARY KEY` 보다 앞):

```sql
ALTER TABLE "ledger_customer_links" DROP CONSTRAINT "ledger_customer_links_pkey";
```

  아직 어디에도 적용하지 않은 생성물이라 고쳐도 된다. 뷰를 지우거나 다시 만드는 문장이 섞여 있으면 멈추고 `schema.ts` 를 다시 본다(뷰가 다시 만들어지면 `ledger_reader` 권한이 사라진다).

- [ ] **Step 5: 스크래치 DB 에 적용하고 통과 확인** — `ANALYTICS` 스크래치 DB 에 drizzle migrate → Step 2 명령이 전부 통과. 이어서 `\dp ledger_lines_v` 로 `ledger_reader` 의 읽기 권한이 남아 있는지 본다(전용 계정을 만든 스크래치 DB 일 때).

- [ ] **Step 6: Commit** — `schema.ts` + SQL + `drizzle/meta/` 를 한 커밋으로. `feat(analytics): 고객 장부 짝을 회원 기준으로, 지울 코드 표`

---

### Task 2: 영구 삭제 때 짝을 지우고 코드를 잊는다

**Files:**
- Create: `apps/analytics/src/datasets/customer-ledger/ledger-customer-link.repository.ts`
- Create: `apps/analytics/src/datasets/customer-ledger/ledger-customer-link.repository.integration.spec.ts`
- Modify: `apps/analytics/src/datasets/customer-purchases/user-deletion-events.consumer.ts`, 그 `.spec.ts`
- Modify: `apps/analytics/src/analytics.module.ts` (provider 등록)

**Interfaces:**
- Consumes: Task 1 의 `ledgerCustomerLinks`·`ledgerForgottenCodes`, `DbTx`(`apps/analytics/src/db.types.ts`).
- Produces:

```ts
@Injectable()
export class LedgerCustomerLinkRepository {
  /** 그 회원의 짝을 지운다. 그 코드를 가리키는 회원이 더 없으면 코드를 지울 코드에 적는다(이미 있으면 시각만 지금으로). */
  forgetMember(userId: string, tx?: DbTx): Promise<{ customerCode: string | null; forgotten: boolean }>;
}
```

  한 트랜잭션이다(`this.database.run(…, tx)`). 짝이 없던 회원이면 `{ customerCode: null, forgotten: false }`.

- [ ] **Step 1: 실패하는 통합 스펙** (`describeIfDb`, 태그로 만든 코드·회원 id, 끝나면 그 줄만 지운다)

```ts
it('혼자 쓰던 코드면 짝을 지우고 코드를 적는다', …)        // → { customerCode: codeA, forgotten: true }, links 0줄, forgotten 1줄
it('같은 코드의 다른 회원이 남으면 코드는 적지 않는다', …)  // u1·u2 → codeB. forgetMember(u1) → { customerCode: codeB, forgotten: false }, u2 짝 남음, forgotten 0줄
it('남은 회원까지 지우면 그때 적는다', …)                   // 이어서 forgetMember(u2) → forgotten: true
it('짝이 없던 회원이면 아무것도 하지 않는다', …)            // → { customerCode: null, forgotten: false }
it('같은 회원을 두 번 지워도 같다', …)                      // 두 번째 호출 → { customerCode: null, forgotten: false }, forgotten 줄 수 그대로
it('다시 짝지어졌다가 또 지워지면 시각이 새로 적힌다', …)   // forgotten_at 을 과거로 고쳐 두고 → 호출 뒤 그보다 늦다
```

- [ ] **Step 2: 실패 확인** — `DATABASE_URL=… npx jest --runInBand apps/analytics/src/datasets/customer-ledger/ledger-customer-link` → 모듈 없음.

- [ ] **Step 3: `forgetMember` 구현** — `delete … returning customer_code` → 남은 짝 수 조회 → 0 이면 `insert … on conflict (customer_code) do update set forgotten_at = now()`. `db.query.*` 를 쓰지 않는다.

- [ ] **Step 4: 통과 확인** — Step 2 명령.

- [ ] **Step 5: 소비자 단위 스펙을 고친다** — 생성자 셋째 인자로 `{ forgetMember: jest.fn().mockResolvedValue({ customerCode: null, forgotten: false }) }`.

```ts
expect(links.forgetMember).toHaveBeenCalledWith('user-1');   // 영구 삭제
expect(links.forgetMember).not.toHaveBeenCalled();            // userId 가 빈 이벤트
```

- [ ] **Step 6: 소비자·모듈 배선** — `onUserPermanentDeleted` 에서 `forgetCustomer` · `deleteByUser` 다음에 `forgetMember(payload.userId)`. 로그에는 회원 id 와 `forgotten` 여부만(코드는 찍지 않는다). 머리 주석에 «고객 장부의 짝» 을 더한다. `analytics.module.ts` providers 에 `LedgerCustomerLinkRepository`.

- [ ] **Step 7: 확인** — `npx jest --runInBand apps/analytics/src/datasets/` 통과, `npm run type-check` 0.

- [ ] **Step 8: Commit** — `feat(analytics): 영구 삭제된 회원의 장부 짝을 지우고 코드를 잊는다`

---

### Task 3: 지울 코드 목록을 내는 스크립트

**Files:**
- Create: `scripts/ops/customer-ledger/forget-codes.ts`, `forget-codes.spec.ts`, `forget-codes.integration.spec.ts`
- Create: `scripts/ops/customer-ledger/forget-list.ts`

**Interfaces:**
- Produces:

```ts
export type ForgetReason = 'member-deleted' | 'five-years';
export type ForgetRow = { customerCode: string; forgetOn: string; reason: ForgetReason };

/** 한국 날짜의 오늘(YYYY-MM-DD). */
export function seoulToday(now: Date): string;
/** 두 갈래를 코드 하나에 한 줄로. 둘 다에 있으면 member-deleted 를 남긴다. 코드순. */
export function mergeForgetRows(deleted: ForgetRow[], old: ForgetRow[]): ForgetRow[];
export function toForgetCsv(rows: ForgetRow[]): string;   // 머리글 customer_code,forget_on,reason
/** 조회만 한다. */
export function selectForgetRows(sql: postgres.Sql, today: string): Promise<ForgetRow[]>;
```

- `selectForgetRows` 의 두 갈래(둘 다 **지금 짝이 있는 코드는 뺀다**):
  - `member-deleted`: `ledger_forgotten_codes` 의 코드. `forget_on` = `forgotten_at`(UTC 벽시계)의 한국 날짜. 그 날짜보다 **늦은** 과거 줄(`ordered_on > forget_on`)이 있는 코드는 뺀다 — 지운 뒤 다시 주문한 사람이다.
  - `five-years`: `ledger_import_lines` 에서 코드별 `max(ordered_on) < today − 5년`. `forget_on` = 그 `max(ordered_on)`.
- `forget-list.ts <out.csv>`: 접속은 `load-lines.ts` 의 `connect()` 와 같다(그 함수를 `scripts/ops/customer-ledger/analytics-db.ts` 로 옮겨 둘이 함께 쓴다). 파일은 0600 으로 쓰고 사유별 건수만 찍는다. `--apply` 는 없다(읽기만).

- [ ] **Step 1: 실패하는 단위 스펙**

```ts
expect(seoulToday(new Date('2026-12-21T15:30:00Z'))).toBe('2026-12-22');
expect(mergeForgetRows(
  [{ customerCode: 'C-BBBBBBBBBBBB', forgetOn: '2026-12-01', reason: 'member-deleted' }],
  [{ customerCode: 'C-BBBBBBBBBBBB', forgetOn: '2020-01-05', reason: 'five-years' },
   { customerCode: 'C-AAAAAAAAAAAA', forgetOn: '2021-03-02', reason: 'five-years' }],
)).toEqual([
  { customerCode: 'C-AAAAAAAAAAAA', forgetOn: '2021-03-02', reason: 'five-years' },
  { customerCode: 'C-BBBBBBBBBBBB', forgetOn: '2026-12-01', reason: 'member-deleted' },
]);
expect(toForgetCsv([])).toBe('customer_code,forget_on,reason\n');
```

- [ ] **Step 2: 실패하는 통합 스펙** (`describeIfDb`, `today = '2026-12-21'`, 태그 코드 다섯. 결과는 태그 코드만 추려 비교한다)

| 준비 | 기대 |
|---|---|
| 마지막 줄 `2021-12-20`, 짝 없음 | `five-years`, `forgetOn '2021-12-20'` |
| 마지막 줄 `2021-12-21`, 짝 없음 | 없음 (딱 5년은 아직) |
| 마지막 줄 `2020-01-01`, 짝 있음 | 없음 |
| forgotten(`2026-11-30T16:00:00` UTC), 줄 `2026-12-01` 까지 | `member-deleted`, `forgetOn '2026-12-01'` |
| forgotten(같은 시각), 줄 `2026-12-02` 있음 | 없음 |

- [ ] **Step 3: 실패 확인** — `npx jest --runInBand scripts/ops/customer-ledger/forget-codes` (통합은 `DATABASE_URL=…` 붙여).

- [ ] **Step 4: 구현** — `forget-codes.ts`, `analytics-db.ts`(옮기기), `forget-list.ts`. `load-lines.ts` 는 옮긴 `connect` 를 import 하게만 고친다.

- [ ] **Step 5: 통과 확인** — Step 3 명령 + `npx jest --runInBand scripts/ops/customer-ledger/` + `npm run type-check`.

- [ ] **Step 6: Commit** — `feat(scripts): 고객 장부 — 지울 코드 목록`

---

### Task 4: 대응표의 지운 표시와 정리 (로컬)

**Files:**
- Modify: `scripts/ops/customer-ledger/local/vault.py`, `prepare.py`
- Create: `scripts/ops/customer-ledger/local/forget.py`
- Test: `scripts/ops/customer-ledger/local/test_local.py`

**Interfaces:**
- Produces (`vault.py`) — 파일 안 JSON 에 `forgotten: {코드: 'YYYY-MM-DD'}` 를 더한다. `MAGIC` 은 그대로, 이 칸이 없는 파일은 빈 것으로 읽는다.

```python
def forget(self, code: str, forget_on: str) -> bool:
    """지운 표시를 남기고(이미 있으면 더 늦은 날짜), 그 날짜까지의 주문으로 든 사람이면 이름·번호를 지운다. 지웠으면 True.
    마지막 주문이 forget_on 보다 늦은 사람은 지우지 않는다."""
def put(self, code, name, phone, last_order_on) -> None:
    """(더해지는 규칙) 지운 표시의 날짜 이하인 주문은 무시한다 — 옛 파일을 다시 돌려도 되살아나지 않는다."""
def put_member(self, code: str, name: str, phone: str) -> bool:
    """회원을 넣는다. 없던 코드면 last_order_on '' 로 넣고 True. 있던 코드면 그대로 두고 False.
    지운 표시가 있으면 걷는다(지금 살아 있는 회원이다). 번호가 다르면 put 과 같은 ValueError."""
def forgotten_count(self) -> int
```

- Produces (`forget.py`):

```python
MAX_AGE_SECONDS = 24 * 3600
class StaleForgetList(Exception): ...
def read_forget_list(path: str, now: float | None = None) -> list[tuple[str, str]]:
    """(코드, forget_on) 목록. 머리글이 customer_code,forget_on,reason 이 아니거나 코드·날짜 모양이 틀리면 ValueError.
    파일 수정 시각이 24시간보다 오래면 StaleForgetList — 오래된 목록으로 정리했다고 넘어가지 않게."""
def apply(vault, rows) -> int:   # 이름·번호를 지운 수
# 명령: python -I forget.py --vault <대응표> --codes <지울 코드 파일>   → 정리하고 저장, 건수만 찍는다
```

- Produces (`prepare.py`): 필수 인자 `--forget <지울 코드 파일>`. 대응표를 연 뒤·줄을 읽기 전에 `forget.apply` 를 돈다(새로 만드는 대응표여도 인자는 필수 — 빈 목록 파일을 준다). 끝줄에 「정리로 지운 사람 N」 을 더 찍는다.

- [ ] **Step 1: 실패하는 테스트** (`VaultTest`·새 `ForgetTest`·`PrepareTest` 에)

```python
def test_forget_removes_entry_and_blocks_old_orders(self):
    v.put(CODE, '가', '01000000001', '2020-03-01')
    self.assertTrue(v.forget(CODE, '2020-03-01'))
    self.assertIsNone(v.get(CODE))
    v.put(CODE, '가', '01000000001', '2020-03-01'); self.assertIsNone(v.get(CODE))       # 옛 주문은 못 되살린다
    v.put(CODE, '가', '01000000001', '2026-12-05'); self.assertEqual(v.get(CODE)['last_order_on'], '2026-12-05')
def test_forget_keeps_someone_who_ordered_later(self):
    v.put(CODE, '가', '01000000001', '2026-12-05'); self.assertFalse(v.forget(CODE, '2026-12-01')); self.assertIsNotNone(v.get(CODE))
def test_forget_marks_unknown_code(self):       # 대응표에 없던 코드도 표시는 남는다 → 뒤의 옛 주문 put 이 무시된다
def test_forgotten_survives_save_and_open(self)
def test_opens_file_without_forgotten_field(self):  # 'forgotten' 없는 JSON 으로 직접 만든 파일 → open 성공, forgotten_count() == 0
def test_put_member_adds_and_clears_mark(self):
    v.forget(CODE, '2026-12-01'); self.assertTrue(v.put_member(CODE, '나', '01000000001'))
    self.assertEqual(v.get(CODE), {'name': '나', 'phone': '01000000001', 'last_order_on': ''}); self.assertEqual(v.forgotten_count(), 0)
def test_put_member_keeps_existing_entry(self):  # 주문으로 든 이름을 덮지 않는다, False
def test_put_member_refuses_other_phone(self)
def test_read_forget_list_rejects_stale_file(self):   # now = mtime + 24*3600 + 1 → StaleForgetList
def test_read_forget_list_rejects_bad_header_and_shapes(self)
def test_prepare_forgets_before_loading(self):   # 지울 목록에 든 코드의 옛 줄이 파일에 있어도 끝난 대응표에 그 코드가 없다. 줄 파일에는 그 줄이 그대로 있다
```

- [ ] **Step 2: 실패 확인** — `cd scripts/ops/customer-ledger/local && <venv>/bin/python -m unittest` → 새 테스트 실패.

- [ ] **Step 3: 구현** — `vault.py`(`open`·`save`·`__init__` 에 `forgotten` 실어 나르기 포함), `forget.py`, `prepare.py`(`main` 과 `run` 호출부. `write_lines` 는 그대로).

- [ ] **Step 4: 통과 확인** — Step 2 명령, 전부 통과(기존 테스트 포함 — `run`·`main` 의 모양이 바뀌면 기존 `PrepareTest` 를 그에 맞춘다).

- [ ] **Step 5: Commit** — `feat(scripts): 고객 장부 대응표 — 지운 표시와 정리`

---

### Task 5: 회원 번호 내려받기

**Files:**
- Create: `scripts/ops/customer-ledger/member-export-rules.ts`, `member-export-rules.spec.ts`
- Create: `scripts/ops/customer-ledger/export-members.ts`

**Interfaces:**
- Consumes: `scripts/ops/cutover-preflight/db.ts` 의 `connect`·`linkedResource('IdpDb')`·`readOnly`(user-service DB 접속 선례).
- Produces:

```ts
export type MemberRow = { userId: string; name: string; phone: string };
/** 레포 안이면 Error. 번호가 든 파일을 실수로 커밋할 자리에 쓰지 않는다. */
export function assertOutsideRepo(outPath: string, repoRoot: string): void;
export function toMembersCsv(rows: MemberRow[]): string;   // 머리글 user_id,name,phone · RFC 4180 따옴표
```

- 명령: `export-members.ts --tenant <id> --out <레포 밖 경로>`. 접속은 `USER_SERVICE_DATABASE_URL`, 없으면 `sst shell` 의 `IdpDb`(`deployments/lcnine/auth` 에서). 읽기 전용 트랜잭션으로 한 번 조회:

```sql
select u.id::text as user_id, u.username as name, p.phone_number as phone
from users u join profiles p on p.user_id = u.id
where u.tenant_id = $1 and u.deleted_at is null and p.phone_number is not null and p.phone_number <> ''
```

- `--tenant` 가 없거나 그 테넌트의 행이 0 이면 파일을 만들지 않고 1 로 끝난다. 파일은 0600, 화면에는 「회원 N명」 만.

- [ ] **Step 1: 실패하는 단위 스펙**

```ts
expect(() => assertOutsideRepo('/repo/tmp/members.csv', '/repo')).toThrow('레포 안');
expect(() => assertOutsideRepo('/repo-vault/members.csv', '/repo')).not.toThrow();   // 이름만 비슷한 옆 폴더
expect(toMembersCsv([{ userId: 'u-1', name: '가,나', phone: '+821000000001' }]))
  .toBe('user_id,name,phone\nu-1,"가,나",+821000000001\n');
```

- [ ] **Step 2: 실패 확인** — `npx jest --runInBand scripts/ops/customer-ledger/member-export-rules`.
- [ ] **Step 3: 구현** — 규칙 파일과 `export-members.ts`. `repoRoot` 는 `git rev-parse --show-toplevel` 이 아니라 이 파일 위치에서 세 단계 위(`path.resolve(__dirname, '../../..')`).
- [ ] **Step 4: 확인** — 스펙 통과, `npm run type-check` 0. 로컬 user-service DB(`bootstrap:e2e:local` 의 시드 계정)로 한 번 돌려 줄 수가 찍히고 파일이 0600 인지 본 뒤 파일을 지운다.
- [ ] **Step 5: Commit** — `feat(scripts): 고객 장부 — 회원 번호 내려받기(레포 밖 파일)`

---

### Task 6: 회원 → 코드, 대응표에 회원 추가 (로컬)

**Files:**
- Create: `scripts/ops/customer-ledger/local/link_members.py`
- Test: `scripts/ops/customer-ledger/local/test_local.py` (새 `LinkMembersTest`)

**Interfaces:**
- Consumes: `phone.normalize`, `customer_code.customer_code`, Task 4 의 `Vault.put_member`·`forget.read_forget_list`·`forget.apply`.
- Produces:

```python
SHARED_LIMIT = 4
def build_links(members, vault) -> tuple[list[tuple[str, str]], dict]:
    """members: {'user_id','name','phone'} 들. (코드, 회원 id) 목록(회원 id 순)과 stats.
    stats = {'members', 'no_phone', 'shared_codes_skipped', 'shared_members_skipped', 'links', 'added_to_vault'}
    번호를 못 읽는 회원은 no_phone. 한 코드에 회원이 SHARED_LIMIT 이상이면 그 회원들은 짝도 대응표도 없다."""
def run(members_path, vault, out_path) -> dict:
    """links 파일은 대응표가 저장된 뒤에만 나타난다(prepare.run 과 같은 .tmp 방식). 회원 파일은 성공해도 실패해도 지운다."""
# 명령: python -I link_members.py --members <회원 파일> --vault <대응표> --forget <지울 코드 파일> --out <links.csv>
```

- 명령은 대응표가 **이미 있어야** 한다(없으면 그만둔다 — 새 대응표는 새 키라 실은 줄과 어긋난다). 정리를 먼저 돌고, 화면에는 stats 의 수만 찍는다. 이름은 공백을 걷지 않고 그대로 넣는다.

- [ ] **Step 1: 실패하는 테스트**

```python
def test_builds_one_link_per_member_and_merges_shared_phone(self):
    # u1 '+82 10-0000-0001', u2 '01000000001', u3 '01000000002'  → u1·u2 는 같은 코드, 짝 3
def test_skips_phone_shared_by_four(self):
    # 네 회원이 01000000003 → 짝 0, vault.get(code) is None, shared_codes_skipped 1, shared_members_skipped 4
def test_three_sharing_is_linked(self)
def test_unreadable_phone_is_counted_not_linked(self):   # '', '0505-000-0000', '+1 555 0100' → no_phone 3
def test_member_does_not_overwrite_order_name(self):     # 주문으로 든 코드 → added_to_vault 0, 이름 그대로
def test_links_file_has_no_pii_and_members_file_is_deleted(self):
    # out 에 이름·번호 글자가 없다(머리글 customer_code,user_id), 회원 파일이 없다
def test_members_file_is_deleted_even_when_it_fails(self):   # vault.save 를 터뜨린다 → 회원 파일 없음, links 파일 없음
```

- [ ] **Step 2: 실패 확인** — `<venv>/bin/python -m unittest` (local 폴더에서).
- [ ] **Step 3: 구현.**
- [ ] **Step 4: 통과 확인** — 같은 명령, 전부 통과.
- [ ] **Step 5: Commit** — `feat(scripts): 고객 장부 — 회원 번호를 코드로, 대응표에 회원 추가`

---

### Task 7: 짝 올리기

**Files:**
- Create: `scripts/ops/customer-ledger/ledger-link-rules.ts`, `ledger-link-rules.spec.ts`
- Create: `scripts/ops/customer-ledger/upsert-links.ts`, `upsert-links.integration.spec.ts`
- Create: `scripts/ops/customer-ledger/load-links.ts`

**Interfaces:**
- Consumes: Task 3 의 `analytics-db.ts` `connect()`, Task 1 의 표.
- Produces:

```ts
export type LedgerLink = { customerCode: string; userId: string };
export const SHARED_LIMIT = 4;
/** 머리글 customer_code,user_id. 코드 모양·회원 id(UUID) 모양이 아니거나, 회원 id 가 겹치거나, 한 코드에 회원이 SHARED_LIMIT 이상이면 줄 번호와 함께 Error. */
export function parseLinksCsv(text: string): LedgerLink[];
/** existing: 회원 id → 지금 코드. */
export function planLinks(links: LedgerLink[], existing: ReadonlyMap<string, string>): { fresh: LedgerLink[]; same: number; moved: LedgerLink[] };
/** 다른 대응표로 만든 파일이면 이유를, 아니면 null. */
export function wrongVaultReason(input: { links: number; codesWithLines: number; same: number; moved: number }): string | null;
/** 한 트랜잭션. on conflict (user_id) do update set customer_code. 지우지 않는다. */
export function upsertLinks(sql: postgres.Sql, links: LedgerLink[]): Promise<number>;
```

- `wrongVaultReason`: `links >= 100 && codesWithLines === 0` → 「과거 줄에 있는 코드가 하나도 없다」 / `moved >= 100 && moved > same` → 「이미 올린 짝의 코드가 대부분 바뀐다」.
- `load-links.ts <links.csv> [--apply]` 가 찍는 것: 파일 짝 · 새로 · 그대로 · 코드 바뀜 · 과거 줄이 있는 코드 수 · 뷰의 고객 수(적용 전, `--apply` 면 적용 뒤도). `wrongVaultReason` 이 있으면 조회만이어도 1 로 끝난다.

- [ ] **Step 1: 실패하는 단위 스펙**

```ts
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
expect(parseLinksCsv(`customer_code,user_id\nC-AAAAAAAAAAAA,${U(1)}\n`)).toEqual([{ customerCode: 'C-AAAAAAAAAAAA', userId: U(1) }]);
expect(() => parseLinksCsv('customer_code,user_id,phone\n')).toThrow('머리글');
expect(() => parseLinksCsv('customer_code,user_id\nC-AAAAAAAAAAAA,01000000001\n')).toThrow('2번째 줄');
expect(() => parseLinksCsv(`customer_code,user_id\nC-AAAAAAAAAAAA,${U(1)}\nC-BBBBBBBBBBBB,${U(1)}\n`)).toThrow('겹친다');
// 한 코드에 U(1)~U(4) → throw, U(1)~U(3) → 3줄
expect(planLinks([a1, b2, c3], new Map([[U(1), 'C-AAAAAAAAAAAA'], [U(2), 'C-ZZZZZZZZZZZZ']])))
  .toEqual({ fresh: [c3], same: 1, moved: [b2] });
expect(wrongVaultReason({ links: 100, codesWithLines: 0, same: 0, moved: 0 })).toContain('과거 줄');
expect(wrongVaultReason({ links: 99, codesWithLines: 0, same: 0, moved: 0 })).toBeNull();
expect(wrongVaultReason({ links: 500, codesWithLines: 300, same: 99, moved: 100 })).toContain('바뀐다');
expect(wrongVaultReason({ links: 500, codesWithLines: 300, same: 400, moved: 5 })).toBeNull();
```

- [ ] **Step 2: 실패하는 통합 스펙** (`describeIfDb`)

```ts
it('새 짝을 넣고, 다시 올리면 그대로다', …)                 // upsert 2 → 줄 2, 한 번 더 → 줄 2
it('회원의 번호가 바뀌면 그 회원의 코드만 바뀐다', …)        // 같은 userId, 다른 코드 → 그 줄의 customer_code 가 새 값
it('파일에 없는 회원의 짝은 그대로 둔다', …)
it('두 회원이 한 코드를 가리킬 수 있다', …)
```

- [ ] **Step 3: 실패 확인** — `npx jest --runInBand scripts/ops/customer-ledger/ledger-link-rules scripts/ops/customer-ledger/upsert-links`.
- [ ] **Step 4: 구현** — 세 파일. CSV 쪼개기는 `ledger-line-rules.ts` 의 `splitCsv` 를 export 해 함께 쓴다.
- [ ] **Step 5: 통과 확인** — Step 3 + `npm run type-check`.
- [ ] **Step 6: Commit** — `feat(scripts): 고객 장부 — 코드↔회원 짝 올리기`

---

### Task 8: 로컬 리허설, README, 게이트

**Files:**
- Modify: `scripts/ops/customer-ledger/README.md`

- [ ] **Step 1: 리허설** — 스크래치 analytics DB(Task 1 마이그 적용, 과거 줄 실린 것)와 로컬 user-service DB 로 끝까지 한 번:
  `forget-list.ts` → `export-members.ts --tenant <로컬 테넌트>` → (임시 대응표로) `link_members.py` → `load-links.ts`(조회만) → `--apply` → 다시 `load-links.ts` 가 «새로 0». 임시 대응표·파일은 끝나고 지운다. 로컬 대응표가 리허설 DB 의 코드와 달라 `wrongVaultReason` 에 걸리면 그것이 기대한 결과다 — 그때는 같은 임시 대응표로 과거 줄 몇 줄을 만들어 실은 뒤 다시 본다.

- [ ] **Step 2: README** — 더하거나 고칠 절:
  - «싣기»·«보충분» 의 `prepare.py` 명령에 `--forget`, 그 앞에 `forget-list.ts`.
  - 새 절 «회원 짝짓기»: 네 명령(지울 목록 → 회원 내려받기 → `link_members.py` → `load-links.ts` 조회·적용), 회원 파일은 레포 밖·스크립트가 지움, 넷 이상 공유 제외, 짝은 지우지 않음, 새 회원은 다음에 돌릴 때까지 회원 id 로 보임, **짝이 생기면 화면의 고객 수·순위가 달라진다**.
  - 새 절 «지우기»: 영구 삭제 때 서버가 하는 일, 5년, 지운 표시, `forget.py` 단독 명령, 24시간 지난 목록은 거절.
  - «배포»: 5단계 = analytics `db:migrate` → Analytics. 뷰를 안 바꾸므로 `create-reader-role.ts` 를 다시 돌리지 않는다. 짝을 올린 뒤 `try-specs.ts` 로 견적·시간을 다시 잰다.
  - «테스트» 명령에 새 스펙 경로.

- [ ] **Step 3: 게이트** — `npm run type-check` 0 · `npx jest --maxWorkers=2`(이 PC 의 한국어 시각 표기 7건 외 실패 0) · `<venv>/bin/python -m unittest` · `DATABASE_URL=<스크래치> npx jest --runInBand scripts/ops/customer-ledger/ apps/analytics/src/datasets/customer-ledger/`.

- [ ] **Step 4: Commit** — `docs(scripts): 고객 장부 — 회원 짝짓기·지우기 절차`

---

## 머지 뒤 라이브 절차 (코드 작업 아님 — 사용자와 함께)

1. `npm run deploy:preflight -- --stage live` → analytics `db:migrate` → Analytics 배포.
2. `forget-list.ts` (services 에서 `sst shell`) → `~/ledger-vault/forget.csv`. 첫 실행의 `five-years` 는 233 안팎이어야 한다(12-21 집계).
3. **사용자:** `export-members.ts --tenant … --out ~/ledger-vault/members.csv` (auth 에서 `sst shell`, 터널).
4. **사용자:** `link_members.py` (대응표 암호). 기대: 회원 약 4,800 · 넷 이상 공유로 제외 코드 1(회원 14).
5. `load-links.ts` 조회 → 수를 사용자와 보고 → `--apply`.
6. `try-specs.ts` 로 예시 여덟의 견적·시간. 가장 큰 견적이 한도의 절반을 넘으면 한도를 다시 정한다.
7. 확인: 누적 금액 상위 200명의 마지막 주문 월 분포를 다시 집계 — 5~6월에 몰렸던 145명이 풀렸는지. 뷰의 `u:` 고객 수(전 2,937 → 번호 없는 회원 수준).
8. 화면을 쓰는 두 사람에게 «고객 수·순위가 달라졌다» 를 알린다.
