# 고객 장부 싣기

과거 주문 줄을 analytics 의 `ledger_import_lines` 에 싣는다. 설계는 `docs/superpowers/specs/2026-12-20-customer-ledger-query-design.md`.

- `local/` 은 **서버에 붙지 않는다.** 받은 주문 파일을 풀어 전화번호를 고객 코드로 바꾸고, 이름·번호는 대응표(암호 파일)에만 남긴다.
- `load-lines.ts` 가 올리는 줄 파일에는 **이름·번호가 없다.** 고객 코드(`C-…`)만 있다. 허용 밖의 열이나 전화번호처럼 보이는 값이 있으면 올리기를 거절한다.

## 준비

```bash
python3 -m venv <레포 밖 경로>/venv
<venv>/bin/pip install -r scripts/ops/customer-ledger/local/requirements.txt
cp scripts/ops/customer-ledger/local/sellers.example.json <레포 밖 경로>/sellers.json   # 실제 판매처명을 채운다
```

`sellers.json` 은 「받은 파일의 판매처명 → `market` | `legacy-mall`」 이다. 여기 없는 판매처는 싣지 않는다. 자사몰 주문은 넣지 않는다 — 뷰가 주문 사실에서 직접 읽는다(`mall`). 판매처 실명이 든 이 파일은 레포에 두지 않는다.

## 싣기

```bash
# 1. 로컬: 대응표와 줄 파일을 만든다. 암호 둘(대응표, 받은 파일)을 묻는다.
<venv>/bin/python -I scripts/ops/customer-ledger/local/prepare.py \
  --months <받은 .xls 폴더> --sellers <sellers.json> --vault <대응표 파일> --out <lines.csv>

# 2. 조회만: 무엇이 들어갈지 센다
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/load-lines.ts <lines.csv>

# 3. 싣는다
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/load-lines.ts <lines.csv> --apply
```

- 1 이 찍는 「읽은 줄」을 받은 파일들의 조회 건수 합과 맞춰 본다. 빠진 줄은 사유별로 찍힌다(싣지 않는 판매처 · 출고불가능 · 이름·번호 없음 · 상품 이름·주문 번호에 그 사람의 이름·번호가 섞임). `sellers.json` 에 적었는데 한 줄도 안 걸린 판매처가 있으면 경고가 나온다 — 이름 오타다.
- 줄 파일은 대응표가 저장된 뒤에만 생긴다. 도중에 죽으면 줄 파일이 없으니 다시 돌린다.
- 2·3 은 줄 번호가 같은데 고객 코드나 주문 번호가 이미 실린 것과 다르면 **아무것도 싣지 않고 끝낸다.** 다른 대응표로 만든 파일이라는 뜻이다(아래 🔴).
- 배포 환경에서는 터널을 띄우고 `deployments/lcnine/services` 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/customer-ledger/load-lines.ts …`.
- 라이브에 처음 실을 때는 `--apply` 앞뒤의 「표 전체」 줄 수를 적어 둔다.
- 암호를 매번 치기 싫으면 `LEDGER_PASSPHRASE`·`LEDGER_FILE_PASSWORD` 환경변수로 준다(셸 기록에 남지 않게).

## 보충분

마켓 주문은 수집을 이 시스템으로 옮길 때까지 바깥 도구에만 쌓인다. 새로 받은 달 파일을 같은 폴더에 두고 위 세 명령을 그대로 다시 돌린다. 이미 실은 줄은 원본 줄 번호로 건너뛴다.

처음 보충할 때는 이미 실은 기간과 **겹치게** 받아, 2 의 「이미 있음」이 겹친 기간의 줄 수와 맞는지 본다 — 다시 받은 파일에서 줄 번호가 달라진다면 여기서 드러난다.

## 명단에서 연락처 뽑기

```bash
<venv>/bin/python -I scripts/ops/customer-ledger/local/extract.py --vault <대응표 파일> --in <명단.csv> --out <결과.csv>
```

명단의 `customer_code` 열 옆에 이름·번호를 붙인다. 대응표에 없는 코드는 빈 칸으로 두고 그 수를 알린다. **결과 파일은 개인정보다 — 쓰고 지운다.**

## 🔴 대응표

- 대응표에는 「코드 ↔ 이름·번호」와 **코드를 만드는 비밀 키**가 함께 들어 있다.
- 잃으면 과거 고객이 누구인지 되찾을 수 없다. 새로 만들면 키가 달라져 **이미 실은 줄의 코드와 어긋난다** — 같은 사람이 다른 고객으로 실린다.
- 레포·서버·공유 폴더에 두지 않는다. 사본 하나를 따로 보관한다.
- 유출되면 그대로 개인정보 유출이다.

## 계산기 켜는 법

계산기(`POST /ledger/run`)는 앱의 DB 계정이 아니라 **뷰 `ledger_lines_v` 하나만 읽는 계정**(`ledger_reader`)으로 따로 붙는다. 접속 정보가 없으면 꺼진 채로 뜬다(503).

```bash
# 1. 비밀번호를 정해 Secret 에 넣는다 (16자 이상, 사람이 직접)
npx sst secret set LedgerReaderDbPassword <값> --stage <stage>

# 2. 같은 값으로 계정을 만든다 (터널을 띄우고 deployments/lcnine/services 에서)
LEDGER_READER_PASSWORD=<값> npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/customer-ledger/create-reader-role.ts          # 무엇을 할지만
LEDGER_READER_PASSWORD=<값> npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/customer-ledger/create-reader-role.ts --apply

# 3. 배포한다 — analytics 가 LEDGER_READER_DATABASE_URL 을 받는다
```

- 계정에 걸리는 것: 쿼리 10초, 접속 2개, 읽기 전용, 병렬 끔, 겹친 반복문 조인 끔, 임시 파일·작업 메모리 상한. 스크립트는 여러 번 돌려도 같은 상태가 된다(비밀번호를 바꿀 때도 이 스크립트).
- 마이그가 먼저다 — 뷰가 없으면 2 가 권한을 줄 곳이 없다.
- 🔴 **뷰를 바꾸는 마이그를 적용한 뒤에는 2 를 다시 돌린다.** 뷰를 지우고 다시 만들면 전용 계정의 읽기 권한이 사라져 모든 질문이 500 이 된다.
- 끄려면 Secret 을 빈 값으로 두고 배포한다. 계정까지 없애려면 `drop role ledger_reader`(권한을 먼저 거둔다).
- 로컬에서는 `LEDGER_READER_DATABASE_URL` 을 `apps/analytics/.env` 에 직접 적는다.
- 켠 뒤, 그리고 줄 수가 크게 늘었을 때 `LEDGER_READER_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/try-specs.ts` 로 예시 질문들의 견적과 시간을 잰다. 가장 큰 견적이 한도(`LEDGER_MAX_COST`)의 절반을 넘으면 한도를 다시 정한다.

## 배포

스키마 변경은 추가뿐이다 — 1단계의 `ledger_import_lines`·`ledger_customer_links`·뷰 `ledger_lines_v`, 4단계의 질문 기록 `ledger_queries`. 모두 `migrate → deploy` 다.

4단계(글로 묻기)는 이 순서로 낸다: analytics `db:migrate` → Analytics → AI → AdminWeb.

- ai 에 `ANALYTICS_SERVICE_URL` 이 새로 든다(SST 가 analytics 주소를 넣는다. 로컬은 `apps/ai/.env`).
- `LEDGER_AI_MODEL` 은 안 넣어도 된다. 넣는다면 서버 쪽 대체 모델(server-side fallback)을 지원하는 모델이어야 한다 — 지원하지 않는 모델이면 모든 질문이 502 다.
- 🔴 **배포 전 관문:** 새 마이그를 스크래치 DB 에 적용하고 DB 통합 스펙 둘을 돌린다 — `ledger-query.runner.integration.spec.ts`·`ledger-question.reader.integration.spec.ts`(아래 «테스트»). 둘 다 아직 한 번도 돌지 않았다.
- 켜기 전에 실제로 몇 번 물어 본다: ai 로그의 사용량 줄에서 캐시 읽기 토큰(`cacheReadTokens`)이 0 이 아닌지, 한 요청이 60초 안에 넉넉히 끝나는지 본다.

알고 있는 한계:

- 질문 글은 저장되고(`ledger_queries.question`) 모델에 간다. 전화번호 모양은 거절하지만 이름은 가려낼 수 없고, 기록을 지우는 기한도 아직 없다.
- 물은 질문 하나에 전체 집계가 두 번 돈다 — 시험 실행(결과만 한 줄로 자르고 집계는 끝까지 돈다)과 본 실행.

## 테스트

```bash
npx jest --testPathPattern="ledger-line-rules|ledger-spec|ledger-sql|features/ledger-query/"
npx jest --runInBand apps/ai/src/ledger-ask/ apps/admin-web/src/features/customer-ledger/ apps/admin-web/src/lib/services/analytics/
DATABASE_URL=<스크래치 analytics DB> npx jest --runInBand --testPathPattern="order-facts.integration|ledger-query.runner.integration|ledger-question.reader.integration|reader-role.integration"
DATABASE_URL=<스크래치 analytics DB> npx jest --testPathPattern="ledger-lines-view.integration"
cd scripts/ops/customer-ledger/local && <venv>/bin/python -m unittest
```

워크트리 폴더 이름에 `ledger-query` 가 들어 있으면 그 글자만으로 거르는 패턴은 저장소 전체를 돌린다 — `features/ledger-query/` 처럼 경로로 거른다.
