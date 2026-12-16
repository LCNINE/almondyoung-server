상세설명 본문의 "상세 스펙" 표를 상품정보 칸(브랜드 포함)으로 옮기고 본문의 그 표를 지운다. 이미 값이 있는 칸은 덮어쓰지 않는다.
표 밖의 글이 있거나 상품정보에 없는 항목(예: 색상)이 있는 상품은 정보가 사라지지 않게 건너뛴다.

기본은 확인 모드다. 건수·칸별 채움 건수·예시 5건을 출력하고 `<out>/<db>-proposals.json` 을 쓴다.

로컬: `npx dotenv -e apps/core/.env -- tsx scripts/ops/product-spec-to-info/run.ts --stage local --out <폴더>`
라이브: `deployments/lcnine/services` 에서 `npx sst shell --stage live -- npx tsx ../../../scripts/ops/product-spec-to-info/run.ts --stage live --out <폴더> [--tenant <slug>]`

적용은 `--apply` 를 붙이고 `CORE_API_BASE`·`CORE_ADMIN_TOKEN` 을 환경변수로 준다. 상품마다 초안 생성 → 수정 → 기대 버전 확인 발행(`bulk_import`)을 하고 5초 쉰다.
그사이 수정된 상품은 건너뛰고, 실패하면 그 상품에서 멈춘다. 끝낸 상품은 `<out>/<db>-journal.ndjson` 에 남아 다시 돌려도 반복하지 않는다. `--limit N` 으로 몇 건만 먼저 돌려 본다.
