# 고객 장부 1단계 — 싣기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 과거 주문 줄을 전화번호 없이 analytics DB 에 싣고, 자사몰 주문 사실과 한 모양으로 읽히는 뷰 `ledger_lines_v` 를 만든다. 전화번호·이름은 로컬 대응표에만 남는다.

**Architecture:** 세 조각이다. ① analytics 스키마에 표 둘과 뷰 하나(추가만). ② 로컬 전용 파이썬 도구가 받은 주문 파일을 풀어 고객 코드를 계산하고 대응표(암호 파일)와 «개인정보 없는 줄 파일»을 만든다. ③ tsx 운영 스크립트가 그 줄 파일을 analytics DB 에 멱등하게 넣는다. 앱 코드(컨트롤러·서비스)는 이 단계에서 바뀌지 않는다.

**Tech Stack:** Drizzle(`pgTable`·`pgView`), drizzle-kit generate, postgres.js, tsx, jest / Python 3.12 표준 `unittest`, `msoffcrypto-tool`, `xlrd`, `cryptography`.

**Spec:** `docs/superpowers/specs/2026-12-20-customer-ledger-query-design.md` (§4 뷰의 칸, §6 데이터, §7 로컬 스크립트, §10 순서의 1단계)

## Global Constraints

- 공개 레포다. 고객 이름·번호, 판매처 실명, 실제 고객 수·매출 숫자를 코드·테스트·문서·커밋에 적지 않는다. 테스트 값은 지어낸다(`01000000001`, `가게1`, `acme-market`).
- 전화번호·이름은 서버 DB 와 줄 파일에 들어가지 않는다. 들어가려 하면 스크립트가 거절한다.
- 스키마 변경은 전부 추가다. 배포 순서는 `migrate → deploy`.
- 마이그는 `npm run db:generate:analytics -- --name <설명>` 으로 만들고 손으로 고치지 않는다. 생성된 SQL 은 스크래치 DB 에서 먼저 돌려 본다.
- DB 통합 스펙은 `describeIfDb`(`DATABASE_URL` 있을 때만)로 감싼다. 스펙 안에서 `dotenv.config()` 를 부르지 않는다.
- 운영 스크립트는 기본이 조회만이고 `--apply` 가 있어야 쓴다.
- 채널 코드는 셋뿐이다: `market`(마켓), `legacy-mall`(옛 자사몰), `mall`(자사몰, 뷰가 주문 사실에서 만든다. 줄 파일에는 올 수 없다).
- 「쓴 돈」은 줄 금액 합이다. 자사몰은 전체 취소된 주문의 줄만 뺀다.
- 고객 코드 모양: `C-` + 대문자 base32 12자 (`^C-[A-Z2-7]{12}$`).
- 검증 게이트: `npm run type-check` 0, `npx jest --maxWorkers=2` 실패 0.

## Review Focus

1. 같은 줄 파일을 두 번 올려도 줄 수가 늘지 않는다 → Task 3 `planInsert` 스펙.
2. 번호 표기가 달라도(`010-0000-0001`, `+82 10 0000 0001`, `01000000001`) 같은 고객 코드가 나온다 → Task 2 `test_code_is_stable_across_formats`.
3. 줄 파일에 전화번호처럼 보이는 값이나 허용 밖 열이 있으면 올리기를 거절한다 → Task 3 `parseLedgerCsv` 스펙.
4. 대응표 암호가 틀리면 분명한 오류로 끝나고 파일을 덮어쓰지 않는다. 쓰다가 죽어도 이전 대응표가 남는다 → Task 2 `test_wrong_passphrase_keeps_file`, `test_save_is_atomic`.
5. 과거 주문의 코드와 짝지어진 회원의 자사몰 주문이 뷰에서 같은 고객 키로 나온다. 전체 취소된 주문은 안 나온다 → Task 1 통합 스펙.

---

### Task 1: 표와 뷰

**Files:**
- Modify: `apps/analytics/src/schema.ts` (끝에 추가, `analyticsSchema` 객체에 등록)
- Create: `apps/analytics/drizzle/<timestamp>_add-customer-ledger.sql` (생성물) + `apps/analytics/drizzle/meta/*`
- Test: `apps/analytics/src/datasets/customer-ledger/ledger-lines-view.integration.spec.ts`

**Interfaces:**
- Produces (뒤 Task·뒤 단계가 쓴다):
  - `ledgerImportLines` = 표 `ledger_import_lines`: `source_line_no varchar(64) PK`, `customer_code varchar(16) not null`, `order_no varchar(255) not null`, `channel varchar(20) not null`, `ordered_on date not null`, `product_name text not null`, `qty integer not null`, `amount bigint not null`, `created_at timestamp default now()`. 인덱스 `(customer_code, ordered_on)`.
  - `ledgerCustomerLinks` = 표 `ledger_customer_links`: `customer_code varchar(16) PK`, `user_id varchar(255) not null unique`, `created_at`.
  - `ledgerLinesView` = 뷰 `ledger_lines_v`, 칸: `customer_key text`, `order_key text`, `product_name text`, `channel text`, `ordered_on date`, `qty int`, `amount bigint`, `order_amount bigint`, `first_in_order_product boolean`.

- [ ] **Step 1: 통합 스펙을 먼저 쓴다** — `customer-purchase.reader.integration.spec.ts` 와 같은 틀(`describeIfDb`, `postgres` + `drizzle`, 스위트 고유 꼬리표로 넣고 끝에 그 행만 지운다). 넣는 것과 기대:

```ts
// 과거 줄 2개: 코드 C-AAAAAAAAAAAA, 주문 o1, 상품 '테이프 A' 10000 + '글루 B' 5000, 2024-03-05, channel 'market'
// 짝: C-AAAAAAAAAAAA ↔ user u1
// 자사몰 주문 m1 (fact_customer_orders: sales_channel 'medusa', customer u1, ordered_at 2026-05-01T16:00:00Z, cancelled_at null)
//   fact_order_items 2줄: 같은 상품 '테이프 A' total_price 3000 과 2000
// 자사몰 주문 m2 (customer u1, cancelled_at 있음) 줄 1개
// 자사몰 주문 m3 (customer u2, 짝 없음) 줄 1개 total_price null, unit_price 700, quantity 3
it('과거 주문과 짝지어진 회원의 자사몰 주문이 같은 고객 키로 나온다', …)
//   customer_key 'C-AAAAAAAAAAAA' 인 줄이 4개, channel 은 market 2 + mall 2
it('자사몰 날짜는 한국 날짜다', …)            // m1 줄의 ordered_on = '2026-05-02'
it('전체 취소된 주문은 나오지 않는다', …)       // m2 의 order_key 로 0줄
it('짝 없는 회원은 u: 를 붙인 회원 id 가 고객 키다', …)  // m3 → customer_key 'u:' + u2, amount 2100
it('주문 전체 금액은 그 주문 줄 금액의 합이다', …) // o1 두 줄 모두 order_amount 15000
it('같은 주문의 같은 상품은 첫 줄만 표시된다', …)  // m1 두 줄 중 first_in_order_product 가 true 인 것은 1개
```

- [ ] **Step 2: 실패 확인** — `DATABASE_URL=<스크래치 analytics DB> npx jest --testPathPattern="ledger-lines-view.integration"` → 표·뷰 없음으로 FAIL.

- [ ] **Step 3: `schema.ts` 에 표 둘과 뷰를 더한다.** 뷰는 core 의 `stockSummary` 처럼 `pgView('ledger_lines_v', {칸}).as(sql\`…\`)` 로 선언한다. 정의:

```sql
-- 갈래 1: 과거 줄
select l.customer_code as customer_key, l.channel || ':' || l.order_no as order_key,
       l.product_name, l.channel, l.ordered_on, l.qty, l.amount
from ledger_import_lines l
union all
-- 갈래 2: 자사몰 — 주문 사실에 있는(=자사몰) 취소 안 된 주문의 줄
select coalesce(k.customer_code, 'u:' || o.customer_id), 'mall:' || o.external_order_id,
       coalesce(i.product_name, ''), 'mall',
       ((o.ordered_at at time zone 'UTC') at time zone 'Asia/Seoul')::date,
       i.quantity, coalesce(i.total_price, i.unit_price * i.quantity, 0)::bigint
from fact_customer_orders o
join fact_order_items i on i.sales_channel = o.sales_channel and i.order_key = o.external_order_id
left join ledger_customer_links k on k.user_id = o.customer_id
where o.cancelled_at is null and o.customer_id is not null
```
  바깥에서 `order_amount = sum(amount) over (partition by order_key)`, `first_in_order_product = row_number() over (partition by order_key, product_name order by amount desc) = 1` 을 붙인다. 두 갈래의 `union all` 을 서브쿼리로 감싸고 창 함수 두 개를 붙인 것이 전부다.

- [ ] **Step 4: 마이그 생성** — `npm run db:generate:analytics -- --name add-customer-ledger`. 생성된 SQL 에 `CREATE TABLE` 둘, 인덱스, `CREATE VIEW` 하나만 있는지 읽는다. 다른 표의 변경이 섞였으면 멈추고 원인을 본다.

- [ ] **Step 5: 스크래치 DB 에 적용하고 스펙 통과 확인** — 같은 jest 명령 → PASS. `npm run type-check` → 0.

- [ ] **Step 6: Commit** — `schema.ts` + 마이그 SQL + `drizzle/meta` + 스펙을 한 커밋으로. `[analytics] 고객 장부 표와 뷰를 더한다`

---

### Task 2: 로컬 도구 (개인정보를 만지는 쪽)

서버에 붙지 않는다. 네트워크 코드가 없다.

**Files:**
- Create: `scripts/ops/customer-ledger/local/phone.py`, `code.py`, `vault.py`, `rows.py`, `prepare.py`, `extract.py`, `requirements.txt`, `sellers.example.json`
- Test: `scripts/ops/customer-ledger/local/test_local.py` (`python3 -m unittest`)

**Interfaces:**
- Produces:
  - `phone.normalize(raw: str) -> str` — 실제 번호면 숫자만 남긴 값(`+82`/`82` 머리는 `0` 으로), 아니면 `''`. `''` 인 경우: 빈 값, `*` 포함, 9자리 미만, 넷째 자리부터 전부 같은 숫자, `050` 으로 시작(안심번호), `0` 으로 시작하지 않음.
  - `code.customer_code(key: bytes, phone: str) -> str` — `'C-' + base32(HMAC-SHA256(key, phone))[:12]`.
  - `vault.Vault` — `Vault.create(path, passphrase)`, `Vault.open(path, passphrase)`(틀리면 `WrongPassphrase`), `.key: bytes`(만들 때 무작위 32바이트), `.put(code, name, phone, last_order_on)`, `.get(code) -> dict | None`, `.save()`. 파일 = scrypt 로 만든 열쇠의 AES-256-GCM 으로 잠근 JSON. `save()` 는 임시 파일에 쓰고 `os.replace` 한다.
  - `rows.select(row: dict, sellers: dict) -> dict | None` — 원본 한 줄(열 이름은 받은 파일 그대로: `일련번호`·`주문일자`·`판매처명`·`판매처주문번호`·`주문자`·`주문자휴대폰`·`주문자전화번호`·`수령자`·`수령자휴대폰`·`상품명(상품미매칭시 판매처상품명)`·`판매처상품명`·`주문수량`·`주문금액`·`출고여부`)을 받아 실을 줄이면 `{source_line_no, phone, name, order_no, channel, ordered_on, product_name, qty, amount}`, 아니면 `None`.
  - 줄 파일 `lines.csv` 열(이 순서, 머리글 포함): `source_line_no,customer_code,order_no,channel,ordered_on,product_name,qty,amount`. Task 3 이 읽는다.
  - CLI: `python -I prepare.py --months <폴더> --sellers <json> --vault <파일> --out <lines.csv>` / `python -I extract.py --vault <파일> --in <명단.csv> --out <파일>` (명단의 `customer_code` 열에 `name`·`phone` 열을 붙인다. 대응표에 없는 코드는 빈 칸으로 두고 끝에 그 수를 알린다). 암호는 `getpass` 로 받는다. 환경변수 `LEDGER_PASSPHRASE`·`LEDGER_FILE_PASSWORD` 가 있으면 그것을 쓴다.

`rows.select` 규칙(스펙 §6 싣는 범위):
- `sellers`(판매처명 → `market` | `legacy-mall`)에 없는 판매처는 `None`.
- `출고여부 == '출고불가능'` 이면 `None`.
- 사람은 이 순서로 찾는다: 주문자+주문자휴대폰 → 주문자+주문자전화번호 → 수령자+수령자휴대폰. 이름이 비었거나 `*`·`파기` 가 들어 있으면 그 짝은 건너뛴다. 번호는 `phone.normalize` 가 `''` 가 아니어야 한다. 셋 다 안 되면 `None`.
- `product_name` 은 `상품명(…)` 이 비면 `판매처상품명`. `ordered_on` 은 `주문일자` 앞 10자. `qty`·`amount` 는 쉼표를 떼고 정수(못 읽으면 qty 1, amount 0). `name` 은 공백을 뗀다.

- [ ] **Step 1: 테스트를 쓴다** (`test_local.py`)

```python
def test_normalize_formats(self):
    for raw in ('010-0000-0001', '+82 10 0000 0001', '8210 0000 0001', '01000000001'):
        self.assertEqual(phone.normalize(raw), '01000000001')
def test_normalize_rejects(self):
    for raw in ('', '010-****-0001', '0101111111', '050712345678', '1234567890', '0211111111'):
        self.assertEqual(phone.normalize(raw), '')
def test_code_is_stable_across_formats(self):
    k = b'k' * 32
    self.assertEqual(code.customer_code(k, phone.normalize('010-0000-0001')), code.customer_code(k, phone.normalize('+82 10 0000 0001')))
    self.assertRegex(code.customer_code(k, '01000000001'), r'^C-[A-Z2-7]{12}$')
    self.assertNotEqual(code.customer_code(k, '01000000001'), code.customer_code(b'j' * 32, '01000000001'))
def test_vault_roundtrip(self):          # create → put → save → open → get 이 같은 값, key 도 같다
def test_wrong_passphrase_keeps_file(self):  # open(틀린 암호) → WrongPassphrase, 파일 바이트가 그대로
def test_save_is_atomic(self):            # os.replace 를 예외로 바꿔 save() 가 터져도 open(원래 파일) 이 이전 내용을 준다
def test_select_prefers_orderer(self):    # 주문자·수령자 둘 다 온전하면 주문자의 이름·번호
def test_select_falls_back_to_receiver(self):  # 주문자 칸이 비면 수령자
def test_select_skips(self):              # 모르는 판매처 / 출고불가능 / 이름에 '파기' / 번호가 050 뿐 → None
def test_select_fields(self):             # channel 은 sellers 값, ordered_on '2024-03-05', amount '12,000' → 12000, 상품명 비면 판매처상품명
def test_lines_csv_has_no_pii(self):      # prepare 의 쓰기 함수에 select 결과를 넣어 만든 CSV 어디에도 name·phone 값이 없다
def test_extract_appends_and_counts_missing(self):
```

- [ ] **Step 2: 실패 확인** — `cd scripts/ops/customer-ledger/local && python3 -m unittest -v` → import 오류로 FAIL.
- [ ] **Step 3: 모듈 여섯을 쓴다.** `prepare.py` 는 `--months` 폴더의 `*.xls` 를 이름순으로 하나씩 `msoffcrypto` 로 메모리에서 풀고 `xlrd` 로 읽는다(풀린 파일을 디스크에 쓰지 않는다). 줄마다 `rows.select` → 코드 계산 → `vault.put`(같은 코드는 가장 늦은 주문의 이름·날짜로 덮는다) → 줄 파일에 쓴다. 대응표가 없으면 새로 만들지 물어본 뒤 만든다. 끝에 «읽은 줄 / 실은 줄 / 고객 수 / 채널별 줄 수» 만 찍는다(이름·번호는 찍지 않는다). 대응표는 줄 파일을 다 쓴 뒤 한 번 `save()` 한다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → OK.
- [ ] **Step 5: Commit** — `[ops] 고객 장부 로컬 도구 — 고객 코드·대응표·줄 파일·추출기`

---

### Task 3: 올리는 스크립트

**Files:**
- Create: `scripts/ops/customer-ledger/ledger-line-rules.ts`, `scripts/ops/customer-ledger/load-lines.ts`
- Test: `scripts/ops/customer-ledger/ledger-line-rules.spec.ts`

**Interfaces:**
- Consumes: Task 2 의 `lines.csv` 열, Task 1 의 표 `ledger_import_lines`.
- Produces:
  - `type LedgerLine = { sourceLineNo: string; customerCode: string; orderNo: string; channel: 'market' | 'legacy-mall'; orderedOn: string; productName: string; qty: number; amount: number }`
  - `parseLedgerCsv(text: string): LedgerLine[]` — 어긋나면 줄 번호와 이유를 담아 throw.
  - `planInsert(lines: LedgerLine[], existing: ReadonlySet<string>): { fresh: LedgerLine[]; already: number }`

`parseLedgerCsv` 가 거절하는 것: 머리글이 정해진 여덟 열과 다름(순서 포함) / `customer_code` 가 `^C-[A-Z2-7]{12}$` 아님 / `channel` 이 둘 밖(`mall` 포함) / `ordered_on` 이 `YYYY-MM-DD` 아님 / `qty`·`amount` 가 정수 아님 / `source_line_no` 빈 값·파일 안 중복 / **`order_no`·`product_name` 을 뺀 어느 칸이든 숫자만 추렸을 때 `01` 로 시작하는 10~11자리** (전화번호가 섞여 든 것). 따옴표로 감싼 칸과 칸 안의 쉼표·줄바꿈을 읽는다.

- [ ] **Step 1: 스펙을 쓴다**

```ts
it('정상 줄을 읽는다', …)                    // 따옴표 안의 쉼표가 든 상품명 포함
it('머리글이 다르면 거절한다', …)             // 열 하나 추가('phone'), 순서 바뀜
it('고객 코드 모양이 아니면 거절한다', …)      // '01000000001', 'C-abc'
it('채널 mall 은 줄 파일에 올 수 없다', …)
it('전화번호처럼 보이는 값이 있으면 거절한다', …) // source_line_no 칸에 '010-0000-0001'
it('상품 이름의 숫자는 전화번호로 보지 않는다', …) // product_name '테이프 01012345678' 통과
it('파일 안에서 줄 번호가 겹치면 거절한다', …)
it('이미 있는 줄은 다시 넣지 않는다', …)       // planInsert: existing 에 있는 2개는 already, 나머지만 fresh
it('같은 파일을 두 번 올리면 두 번째는 넣을 것이 없다', …) // fresh.length === 0
```

- [ ] **Step 2: 실패 확인** — `npx jest --testPathPattern="ledger-line-rules"` → FAIL.
- [ ] **Step 3: `ledger-line-rules.ts` 를 쓴다.**
- [ ] **Step 4: `load-lines.ts` 를 쓴다.** 접속은 `backfill-customer-purchase-facts.ts` 의 `connect('analytics', true)` 와 같은 방식(`ANALYTICS_DATABASE_URL` → `sst shell` 의 `Resource.Db`). 인자: `<lines.csv> [--apply]`. 흐름: 파일 읽기 → `parseLedgerCsv` → 있는 `source_line_no` 를 1,000개씩 조회 → `planInsert` → 기본은 «파일 줄 / 이미 있음 / 새로 넣을 줄 / 채널별·연도별 새 줄 수» 만 찍고 끝. `--apply` 면 1,000줄씩 `insert … on conflict (source_line_no) do nothing`, 접속은 하나(`max: 1`), 끝에 표의 전체 줄 수와 `select count(distinct customer_key) from ledger_lines_v` 를 찍는다.
- [ ] **Step 5: 통과 확인** — 같은 jest 명령 → PASS. `npm run type-check` → 0.
- [ ] **Step 6: 로컬 리허설** — 스크래치 analytics DB 에 Task 2 테스트 값으로 만든 줄 파일을 `--apply` 로 두 번 올린다. 두 번째에 «새로 넣을 줄 0» 이 나오고 표의 줄 수가 그대로인지 본다.
- [ ] **Step 7: Commit** — `[ops] 고객 장부 줄 파일을 analytics 에 싣는 스크립트`

---

### Task 4: 절차 문서

**Files:**
- Create: `scripts/ops/customer-ledger/README.md`

- [ ] **Step 1: README 를 쓴다.** 담을 것(이 순서):
  1. 이 폴더가 하는 일 두 줄과 «`local/` 은 서버에 붙지 않는다, 줄 파일에는 이름·번호가 없다».
  2. 준비: venv 와 `pip install -r local/requirements.txt`, `sellers.example.json` 을 레포 밖에 복사해 실제 판매처명을 채운다.
  3. 싣기: `prepare.py` → 찍힌 수를 받은 파일의 조회 건수와 맞춰 본다 → `load-lines.ts`(조회만) → 터널을 띄우고 `--apply`.
  4. 보충분: 새로 받은 달 파일을 같은 폴더에 두고 같은 두 명령을 다시 돌린다(이미 있는 줄은 건너뛴다).
  5. 명단에서 연락처 뽑기: `extract.py`. 결과 파일은 개인정보다 — 쓰고 지운다.
  6. 🔴 대응표: 잃으면 과거 고객이 누구인지 되찾을 수 없고, 새로 만들면 비밀 키가 달라져 **이미 실은 줄과 코드가 어긋난다**. 레포·서버·공유 폴더에 두지 않는다. 사본 하나를 따로 보관한다.
  7. 배포: 마이그만 있다. `migrate → deploy`. 라이브에 처음 실을 때 `--apply` 전후로 `ledger_import_lines` 줄 수를 적어 둔다.
- [ ] **Step 2: 전체 게이트** — `npm run type-check` → 0, `npx jest --maxWorkers=2` → 실패 0, `cd scripts/ops/customer-ledger/local && python3 -m unittest` → OK.
- [ ] **Step 3: Commit** — `[docs] 고객 장부 싣기 절차`

---

## 이 계획에 없는 것 (뒤 단계)

`ledger_forgotten_codes`·정리 스크립트·회원 짝짓기(5단계), `ledger_queries`(4단계), 계산기·전용 읽기 계정(2단계), 화면(3단계). 뷰는 짝 표가 비어 있어도 돈다 — 그동안 회원은 `u:` 키로 보인다.
