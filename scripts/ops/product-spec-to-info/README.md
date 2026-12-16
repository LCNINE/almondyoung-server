상세설명 본문의 "상세 스펙" 표를 상품정보 칸(브랜드 포함)으로 옮기고 본문의 그 표를 지운다. 이미 값이 있는 칸은 덮어쓰지 않는다.
표 밖의 글이 있거나 상품정보에 없는 항목(예: 색상)이 있는 상품은 정보가 사라지지 않게 건너뛴다.

기본은 확인 모드다. 건수·칸별 채움 건수·예시 5건을 출력하고 `<out>/<db>-proposals.json` 을 쓴다.

로컬: `npx dotenv -e apps/core/.env -- tsx scripts/ops/product-spec-to-info/run.ts --stage local --out <폴더>`
라이브: `deployments/lcnine/services` 에서 `npx sst shell --stage live -- npx tsx ../../../scripts/ops/product-spec-to-info/run.ts --stage live --out <폴더> [--tenant <slug>]`

적용은 `--apply` 를 붙이고 `CORE_API_BASE`·`CORE_ADMIN_TOKEN` 을 환경변수로 준다. 어드민 상품 일괄 수정과 같은 경로를 탄다.

1. `--chunk`(기본 100)건씩 상품 일괄 수정 양식을 내려받는다.
2. 양식의 현재 값으로 다시 계산해 상세설명·브랜드·상품정보 열만 고친다.
3. 올린 뒤 검토 단계에서 그 열 밖의 칸이 하나라도 바뀌면 세션을 취소하고 멈춘다. 그사이 MD 가 고친 칸(충돌)은 MD 값을 지킨다.
4. 승인 → 발행이 끝날 때까지 기다린다. 발행은 서버가 5초마다 5건씩 한다.
5. 다음 세션 전에 `--pause`(기본 120)초 쉰다. Medusa 동기화가 따라오게 하려는 것이다.

끝낸 세션은 `<out>/<db>-journal.ndjson` 에 남아 다시 돌려도 반복하지 않는다. `--limit N` 으로 몇 건만 먼저 돌려 본다. 어드민 상품 일괄 수정 화면에서 세션별 바뀐 내용을 볼 수 있다.
