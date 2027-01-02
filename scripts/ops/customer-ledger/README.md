# 고객 장부 싣기

과거 주문 줄을 analytics 의 `ledger_import_lines` 에 싣는다. 설계는 `docs/superpowers/specs/2026-12-20-customer-ledger-query-design.md`.

- `local/` 은 **서버에 붙지 않는다.** 받은 주문 파일을 풀어 전화번호를 고객 코드로 바꾸고, 이름·번호는 대응표(암호 파일)에만 남긴다.
- `load-lines.ts` 가 올리는 줄 파일에는 **이름·번호가 없다.** 고객 코드(`C-…`)만 있다. 허용 밖의 열이나 전화번호처럼 보이는 값이 있으면 올리기를 거절한다.
- 자사몰 회원은 전화번호로 같은 고객 코드에 잇는다(아래 «회원 짝짓기»). 서버에는 「코드 ↔ 회원 id」만 올라간다.
- 탈퇴한 회원과 마지막 주문이 5년 지난 고객은 대응표에서 지운다(아래 «지우기»).

## 준비

```bash
python3 -m venv <레포 밖 경로>/venv
<venv>/bin/pip install -r scripts/ops/customer-ledger/local/requirements.txt
cp scripts/ops/customer-ledger/local/sellers.example.json <레포 밖 경로>/sellers.json   # 실제 판매처명을 채운다
```

`sellers.json` 은 「받은 파일의 판매처명 → `market` | `legacy-mall`」 이다. 여기 없는 판매처는 싣지 않는다. 자사몰 주문은 넣지 않는다 — 뷰가 주문 사실에서 직접 읽는다(`mall`). 판매처 실명이 든 이 파일은 레포에 두지 않는다.

## 싣기

```bash
# 0. 지울 코드 목록을 뽑는다 (조회만 — 아래 «지우기»)
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/forget-list.ts <지울 코드 파일>

# 1. 로컬: 대응표와 줄 파일을 만든다. 암호 둘(대응표, 받은 파일)을 묻는다.
<venv>/bin/python -I scripts/ops/customer-ledger/local/prepare.py \
  --months <받은 .xls 폴더> --sellers <sellers.json> --vault <대응표 파일> --out <lines.csv> --forget <지울 코드 파일>

# 2. 조회만: 무엇이 들어갈지 센다
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/load-lines.ts <lines.csv>

# 3. 싣는다
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/load-lines.ts <lines.csv> --apply
```

- `--forget` 은 필수다. 1 은 줄을 읽기 전에 지울 코드부터 정리한다 — 옛 파일을 다시 돌려도 지운 사람이 대응표에 되살아나지 않는다. 아직 아무것도 싣지 않은 DB 라면 0 은 머리글만 있는 파일을 낸다. 그것을 그대로 준다.
- 지울 코드 파일은 만든 지 24시간이 지나면 거절된다 — 0 과 1 을 한 자리에서 이어 돌린다.
- 1 이 찍는 「읽은 줄」을 받은 파일들의 조회 건수 합과 맞춰 본다. 빠진 줄은 사유별로 찍힌다(싣지 않는 판매처 · 출고불가능 · 이름·번호 없음 · 상품 이름·주문 번호에 그 사람의 이름·번호가 섞임). `sellers.json` 에 적었는데 한 줄도 안 걸린 판매처가 있으면 경고가 나온다 — 이름 오타다.
- 줄 파일은 대응표가 저장된 뒤에만 생긴다. 도중에 죽으면 줄 파일이 없으니 다시 돌린다.
- 2·3 은 줄 번호가 같은데 고객 코드나 주문 번호가 이미 실린 것과 다르면 **아무것도 싣지 않고 끝낸다.** 다른 대응표로 만든 파일이라는 뜻이다(아래 🔴).
- 배포 환경에서는 터널을 띄우고 `deployments/lcnine/services` 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/customer-ledger/load-lines.ts …`.
- 라이브에 처음 실을 때는 `--apply` 앞뒤의 「표 전체」 줄 수를 적어 둔다.
- 암호를 매번 치기 싫으면 `LEDGER_PASSPHRASE`·`LEDGER_FILE_PASSWORD` 환경변수로 준다(셸 기록에 남지 않게).

## 보충분

마켓 주문은 수집을 이 시스템으로 옮길 때까지 바깥 도구에만 쌓인다. 새로 받은 달 파일을 같은 폴더에 두고 위 명령(0~3)을 그대로 다시 돌린다 — 0 의 지울 코드 목록도 새로 뽑는다. 이미 실은 줄은 원본 줄 번호로 건너뛴다.

처음 보충할 때는 이미 실은 기간과 **겹치게** 받아, 2 의 「이미 있음」이 겹친 기간의 줄 수와 맞는지 본다 — 다시 받은 파일에서 줄 번호가 달라진다면 여기서 드러난다.

## 회원 짝짓기

자사몰 회원의 전화번호를 고객 코드로 바꿔, 과거 주문의 고객과 같은 사람으로 잇는다. 서버의 `ledger_customer_links` 에는 「고객 코드 ↔ 회원 id」만 올라간다.

```bash
# 1. 지울 코드 목록 (analytics, 조회만)
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/forget-list.ts <지울 코드 파일>

# 2. 회원 id·이름·번호를 내려받는다 (user-service, 읽기 전용 조회). 🔴 내는 파일은 개인정보다
USER_SERVICE_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/export-members.ts --tenant <테넌트 id> --out <레포 밖 경로>/members.csv

# 3. 로컬: 대응표에 회원을 넣고 짝 파일을 만든다. 대응표 암호를 묻는다. 회원 파일은 이 스크립트가 지운다
<venv>/bin/python -I scripts/ops/customer-ledger/local/link_members.py \
  --members <레포 밖 경로>/members.csv --vault <대응표 파일> --forget <지울 코드 파일> --out <links.csv>

# 4. 조회만: 무엇이 바뀔지 센다 → 올린다
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/load-links.ts <links.csv>
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/load-links.ts <links.csv> --apply
```

- 배포 환경에서는 터널을 띄우고, 1·4 는 `deployments/lcnine/services` 에서, 2 는 `deployments/lcnine/auth` 에서 `npx sst shell --stage <stage> -- npx tsx ../../../scripts/ops/customer-ledger/…` 로 돌린다. 그때는 접속 환경변수를 주지 않고, 파일 경로는 절대 경로로 준다.
- 🔴 **2 부터 4 의 `--apply` 까지 밤을 넘기지 않는다.** 휴면 2년이 지난 계정은 밤 크론이 탈퇴 표시 없이 바로 영구 삭제한다. 그 사이에 끼면 지워진 회원의 짝이 되살아난다. 2 뒤에 탈퇴한 회원도 같다(탈퇴가 먼저 처리되면 4 가 짝을 다시 넣는다).
- 🔴 **3 을 돌렸으면 4 의 `--apply` 까지 한다.** 대응표에는 회원이 들었는데 짝이 없으면, 그 회원이 탈퇴해도 서버가 아무 코드도 적지 않는다 — 대응표에서 지울 길이 없다.
- 2 의 `--tenant` 는 필수다(기본 테넌트는 없다). 탈퇴한 회원과 번호가 없는 회원은 내지 않는다. 그 테넌트의 회원이 0 이면 파일을 만들지 않고 1 로 끝난다.
- 2 가 찍는 회원 수를 기대한 수와 맞춰 본다 — `--tenant` 를 잘못 주면 다른 테넌트의 회원이 대응표에 든다.
- 2 의 `--out` 은 레포 안은 물론 **어떤 git 작업 트리 안도 거절한다.** 폴더는 미리 있어야 한다. 파일은 0600 으로 쓰고 화면에는 건수만 찍는다. 강제 종료되면 `<out>.<pid>.tmp`(0600)가 남을 수 있다 — 지운다.
- 3 은 회원 파일을 **성공해도, 실패해도, 거절해도 지운다.** 암호를 틀리거나 지울 코드 파일이 틀렸어도 지워지니 2 부터 다시 한다. 인자를 빠뜨려 끝난 경우(argparse 오류)에만 회원 파일이 남는다 — 직접 지운다.
- 회원 파일과 지울 코드 파일은 만든 지 24시간이 지나면 거절된다 — 1~3 을 한 자리에서 이어 돌린다.
- 3 은 대응표가 이미 있어야 한다. 짝 파일은 대응표가 저장된 뒤에만 생긴다.
- 같은 번호를 쓰는 회원 둘·셋은 한 고객으로 합친다. **넷 이상이 쓰는 번호는 뺀다** — 그 회원들은 짝도 없고 대응표에도 들지 않는다. 3 이 뺀 코드 수와 회원 수를 찍는다.
- 4 는 회원 id 가 기본 키라 같은 파일을 다시 올려도 줄이 늘지 않는다(다시 조회하면 「새로 0」). 회원이 번호를 바꿨으면 코드를 바꾼다(「코드 바뀜」).
- 번호를 바꾼 회원의 짝은 새 코드로 옮겨진다. 옛 코드에 짝도 과거 줄도 남지 않으면 4 가 그 코드를 `ledger_forgotten_codes` 에 적는다(「잊은 옛 코드」) — 다음 정리에서 대응표의 옛 번호가 지워진다. 과거 줄이 있는 옛 코드는 5년 규칙을 따른다.
- 4 는 **짝을 지우지 않는다.** 파일에 없는 회원의 짝은 그대로 둔다 — 지우는 것은 탈퇴·영구 삭제를 받은 analytics 다(아래 «지우기»).
- 4 는 다른 대응표로 만든 파일로 보이면(짝이 100 이상인데 과거 줄에 있는 코드가 하나도 없다 · 이미 올린 짝의 코드가 대부분 바뀐다) 조회만이어도 1 로 끝나고 올리지 않는다. 「그 가운데 과거 줄이 있는 코드」가 과거 고객과 이어지는 회원의 수다.
- 4 는 올리는 동안 짝 표를 잠근다 — 탈퇴·영구 삭제 처리·다른 올리기와 겹치면 서로 끝나기를 기다린다(화면의 조회는 막지 않는다). 한 트랜잭션이라 반쯤 올라간 상태는 없다.
- 새로 가입한 회원은 다음에 이 절차를 돌릴 때까지 짝이 없다 — 화면에는 회원 id 기준의 따로인 고객으로 보인다.
- 🔴 **짝이 생기면 화면의 고객 수·순위가 달라진다.** 회원으로 따로 세던 사람이 과거 고객과 합쳐진다. 4 가 적용 앞뒤의 「뷰의 고객」 수를 찍는다. 화면을 쓰는 사람에게 알린다.
- 올린 뒤 `try-specs.ts` 로 견적과 시간을 다시 잰다(아래 «계산기 켜는 법»).

## 지우기

대응표의 이름·번호는 두 경우에 지운다: **회원이 탈퇴했을 때**, **마지막 주문이 5년 지났을 때.**

- 탈퇴: analytics 가 탈퇴 이벤트를 받으면 그 회원의 짝을 지우고(탈퇴 없이 바로 영구 삭제되는 휴면 계정은 영구 삭제 이벤트에서), 그 코드를 가리키는 회원이 더 없으면 코드를 `ledger_forgotten_codes` 에 적는다(코드와 시각뿐). 대응표는 로컬에 있어 서버가 지울 수 없다 — 이 표가 「로컬에서 지울 것」의 목록이다.
- 5년: 과거 줄의 마지막 주문일이 한국 날짜의 오늘 − 5년보다 앞선 코드.
- `forget-list.ts` 가 둘을 한 파일(`customer_code,forget_on,reason`)로 낸다. 사유는 `member-deleted`·`five-years` 다. **지금 회원과 짝이 있는 코드는 내지 않는다.** 적힌 뒤 다시 주문한 코드도 내지 않는다. 조회만 한다(`--apply` 없음).
- `prepare.py`·`link_members.py` 는 `--forget` 으로 이 파일을 받아 먼저 정리한다. 따로 정리만 하려면:

```bash
ANALYTICS_DATABASE_URL=… npx tsx scripts/ops/customer-ledger/forget-list.ts <지울 코드 파일>
<venv>/bin/python -I scripts/ops/customer-ledger/local/forget.py --vault <대응표 파일> --codes <지울 코드 파일>
```

- 지운 코드에는 대응표 안에 **지운 표시**(코드 → 날짜)가 남는다. 그 날짜까지의 주문으로는 그 코드의 이름·번호를 다시 넣지 않는다 — 옛 파일을 다시 돌려도 되살아나지 않는다. 그 날짜보다 늦은 주문이 들어오거나 같은 번호의 회원이 짝지어지면 다시 든다.
- 마지막 주문이 목록의 날짜보다 늦은 사람은 지우지 않는다(표시만 남는다).
- 서버의 과거 줄은 지우지 않는다 — 이름·번호가 없는 줄이다. 대응표에서 지우면 그 코드가 누구인지 되찾을 수 없다.
- 만든 지 24시간이 지난 목록은 거절된다 — 다시 뽑는다. 날짜가 내일보다 늦은 줄이 있어도 거절된다.
- 🔴 **정리한 뒤에는 보관해 둔 대응표 사본도 새 파일로 바꾼다.** 옛 사본에는 지운 사람이 남아 있고, 사본으로 되돌리면 지운 표시까지 사라진다.
- `forget.py` 는 지울 코드 파일이 없으면 「지울 코드 파일이 없다: <경로>」 한 줄로 끝난다.
- 정기적으로 도는 것이 아니다 — 사람이 돌릴 때만 지워진다. 싣기·보충분·회원 짝짓기를 돌릴 때마다 함께 돈다.

## 명단에서 연락처 뽑기

```bash
<venv>/bin/python -I scripts/ops/customer-ledger/local/extract.py --vault <대응표 파일> --in <명단.csv> --out <결과.csv>
```

명단 끝에 이름·번호 열을 붙인다. 고객 코드 열의 머리글은 `고객 키`(화면에서 내려받은 명단 그대로) 또는 `customer_code` 다. 대응표에 없는 코드는 빈 칸으로 두고 그 수를 알린다. **결과 파일은 개인정보다 — 쓰고 지운다.**

## 🔴 대응표

- 대응표에는 「코드 ↔ 이름·번호」와 **코드를 만드는 비밀 키**가 함께 들어 있다.
- 잃으면 과거 고객이 누구인지 되찾을 수 없다. 새로 만들면 키가 달라져 **이미 실은 줄의 코드와 어긋난다** — 같은 사람이 다른 고객으로 실린다.
- 레포·서버·공유 폴더에 두지 않는다. 사본 하나를 따로 보관한다.
- 유출되면 그대로 개인정보 유출이다.
- **지운 표시를 모르는 옛 코드로 돌리지 않는다.** 회원 짝짓기·지우기가 들어오기 전 체크아웃의 `prepare.py`·`vault.py` 가 대응표를 저장하면 지운 표시가 사라져, 지운 사람이 되살아난다.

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

스키마 변경은 모두 expand 다(`migrate → deploy`) — 1단계의 `ledger_import_lines`·`ledger_customer_links`·뷰 `ledger_lines_v`, 4단계의 질문 기록 `ledger_queries`, 5단계의 지울 코드 `ledger_forgotten_codes` 와 짝 표의 기본 키 교체(고객 코드 → 회원 id).

4단계(글로 묻기)는 이 순서로 낸다: analytics `db:migrate` → Analytics → AI → AdminWeb.

- ai 에 `ANALYTICS_SERVICE_URL` 이 새로 든다(SST 가 analytics 주소를 넣는다. 로컬은 `apps/ai/.env`).
- `LEDGER_AI_MODEL` 은 안 넣어도 된다. 넣는다면 서버 쪽 대체 모델(server-side fallback)을 지원하는 모델이어야 한다 — 지원하지 않는 모델이면 모든 질문이 502 다.
- 🔴 **배포 전 관문:** 새 마이그를 스크래치 DB 에 적용하고 DB 통합 스펙 둘을 돌린다 — `ledger-query.runner.integration.spec.ts`·`ledger-question.reader.integration.spec.ts`(아래 «테스트»). 둘 다 아직 한 번도 돌지 않았다.
- 켜기 전에 실제로 몇 번 물어 본다: ai 로그의 사용량 줄에서 캐시 읽기 토큰(`cacheReadTokens`)이 0 이 아닌지, 한 요청이 60초 안에 넉넉히 끝나는지 본다.

5단계(회원 짝짓기·지우기)는 이 순서로 낸다: analytics `db:migrate` → Analytics. 그 뒤 «회원 짝짓기» 를 돌린다.

- 마이그는 짝 표의 기본 키를 회원 id 로 바꾼다(코드 하나에 회원 여럿). `deploy:preflight` 분류로 expand 다 — `user_id` 의 unique 제약은 일부러 남겼다(지우는 것은 contract 라 한 파일에 섞지 않았다).
- 🔴 옛 기본 키를 지우는 문장은 제약 이름 `ledger_customer_links_pkey`(Postgres 기본 이름)에 기댄다. 라이브 migrate 전에 `\d ledger_customer_links` 로 이름을 본다 — 다르면 마이그가 실패한다.
- 뷰를 바꾸지 않으므로 `create-reader-role.ts` 를 다시 돌리지 않는다.
- Analytics 가 뜬 뒤부터 탈퇴·영구 삭제가 짝을 지우고 지울 코드를 적는다.
- 짝을 올린 뒤 `try-specs.ts` 로 견적과 시간을 다시 잰다 — 짝이 뷰의 고객 묶음을 바꾼다.

알고 있는 한계:

- 질문 글은 저장되고(`ledger_queries.question`) 모델에 간다. 전화번호 모양은 거절하지만 이름은 가려낼 수 없고, 기록을 지우는 기한도 아직 없다.
- 물은 질문 하나에 전체 집계가 두 번 돈다 — 시험 실행(결과만 한 줄로 자르고 집계는 끝까지 돈다)과 본 실행.
- 넷 이상이 쓰는 번호의 회원은 짝이 없어 과거 주문과 이어지지 않는다.
- 짝은 사람이 «회원 짝짓기» 를 돌릴 때만 더해지고 고쳐진다. 그 사이에 가입하거나 번호를 바꾼 회원은 다음에 돌릴 때 맞춰진다.
- 둘·셋이 쓰는 번호의 대응표 이름은 그 가운데 한 회원의 것이다. 그 회원이 탈퇴해도 같은 번호의 회원이 남아 있으면 이름이 남을 수 있다.
- 탈퇴한 회원은 짝이 지워져, 그 사람의 자사몰 주문이 그때부터 과거 주문과 떨어진 회원 id 고객으로 보인다(탈퇴를 되돌리면 다음 짝짓기에서 다시 이어진다).
- 탈퇴한 날과 같은 날짜의 마켓 주문만 있는 사람은 대응표에서 지워진다. 다음 주문이 들어오면 다시 든다.
- 넷째 계정이 같은 번호로 가입해도 앞의 세 짝은 남는다 — 올리기는 짝을 지우지 않는다.

## 테스트

```bash
npx jest --testPathPattern="ledger-line-rules|ledger-link-rules|member-export-rules|forget-codes.spec|user-deletion-events.consumer|ledger-spec|ledger-sql|features/ledger-query/"
npx jest --runInBand apps/ai/src/ledger-ask/ apps/admin-web/src/features/customer-ledger/ apps/admin-web/src/lib/services/analytics/
DATABASE_URL=<스크래치 analytics DB> npx jest --runInBand --testPathPattern="order-facts.integration|ledger-query.runner.integration|ledger-question.reader.integration|reader-role.integration"
DATABASE_URL=<스크래치 analytics DB> npx jest --testPathPattern="ledger-lines-view.integration"
DATABASE_URL=<스크래치 analytics DB> npx jest --runInBand scripts/ops/customer-ledger/ apps/analytics/src/datasets/customer-ledger/   # 짝 올리기·지울 코드·영구 삭제 처리까지
cd scripts/ops/customer-ledger/local && <venv>/bin/python -m unittest
```

워크트리 폴더 이름에 `ledger-query` 가 들어 있으면 그 글자만으로 거르는 패턴은 저장소 전체를 돌린다 — `features/ledger-query/` 처럼 경로로 거른다.
