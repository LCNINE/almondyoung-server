# Medusa 2.24 전환 런북 (#1215)

PR #1932 를 라이브에 올리는 절차다. **평소처럼 `sst deploy` 만 하면 안 된다.**

| 이유 | 평소 배포에서 생기는 일 |
|---|---|
| 마이그레이션은 MedusaAdmin 이 켜질 때 돈다 | 새 admin 이 스키마를 바꾸는 동안 옛 store 가 주문을 받는다. 옛 store 는 새 스키마에서 상품 조회가 실패한다 |
| ECS 자동 되돌리기가 켜져 있다 | 새 admin 이 부팅에 실패하면 ECS 가 옛 admin 을 바뀐 스키마 위에 다시 띄운다 |
| BullMQ 6 작업 형식은 옛 버전이 못 읽는다 | 옛 admin 과 새 admin 이 같은 큐를 나눠 쓴다 |

그래서 **Medusa 쪽을 전부 멈추고 → DB 를 복제하고 → 0대인 채로 배포하고 → admin, store 순서로 켠다.**

- ⛔ 되돌릴 수 있는 것은 **store 를 켜기 전(§5)까지**다. 그 뒤에는 새 주문이 쌓여 DB 를 되돌리면 주문이 사라진다.
- 멈추는 동안 쇼핑몰의 상품·장바구니·주문·로그인이 안 된다. 점검 화면은 따로 없다.
- channel-adapter 는 `ServicesBundleA` 태스크에서 membership·analytics 와 함께 돈다. **그래서 멤버십 API 와 통계 수집도 같이 멈춘다.**
- core·wallet·물류앱·알림·검색은 계속 돈다. 결제·재고 이벤트는 Kafka 에 쌓였다가 `ServicesBundleA` 가 켜지면 처리된다.
- 배포 명령은 로컬 `sst deploy` 로 쓴다. CodeBuild 배포(`scripts/almondyoung-deploy.py`)는 중간에 멈춰 볼 수 없다.

## 0. 날짜와 시각

- **평일 05:15 KST 시작을 권한다.** store 요청이 하루 중 가장 적은 시간대이고(2026-12 의 2주 평균), channel-adapter·Medusa 의 새벽 일일 작업(02:00~05:10)이 끝난 뒤다.
- 공지는 1시간으로 잡는다. 실제 중단 시간은 재 본 적이 없다. §1 의 이미지 캐시가 안 맞으면 이미지 빌드 시간만큼 길어진다.
- 시작부터 §6 이 끝날 때까지 **다른 사람의 머지와 배포를 멈춘다.** 팀에 먼저 알린다.

## 1. 중단 전 준비 (서비스는 켜져 있다)

명령은 저장소 루트에서, **한 셸에서** 이어서 친다. 터널(`npx sst tunnel --stage live`)과 `aws login --profile login` 이 필요하다.

```bash
export AWS_REGION=ap-northeast-2
AWS="aws --profile login"
CLUSTER=$($AWS ecs list-clusters --query "clusterArns[?contains(@,'lcnine-services-live')]" --output text)
svc() { $AWS ecs describe-services --cluster "$CLUSTER" --services Medusa MedusaAdmin ServicesBundleA \
  --query 'services[].[serviceName,desiredCount,runningCount,taskDefinition,deployments[0].rolloutState]' --output table; }
db() { (cd deployments/lcnine/services && npx sst shell --stage live -- npx tsx ../../../scripts/ops/medusa-224-db.ts "$@"); }
svc
```

- [ ] develop 이 전부 배포돼 있다: `npm run deploy:preflight -- --stage live` 가 대기 마이그 0. 밀린 배포가 있으면 **먼저 따로** 끝낸다 — 이번 배포에는 Medusa 전환만 싣는다.
- [ ] 디스크 여유 20 GB 이상: `df -h /`
- [ ] `db precheck` 가 전부 ✓
- [ ] RDS 여유 공간이 `precheck` 가 보여 준 medusa 크기의 몇 배는 된다(CloudWatch `FreeStorageSpace`).
- [ ] 지금 태스크 정의 세 개를 적어 둔다(§7 에서 쓴다). `svc` 출력의 `Medusa:<번호>`·`MedusaAdmin:<번호>`·`ServicesBundleA:<번호>`
- [ ] 팀에 머지·배포 중지를 알린다.
- [ ] PR #1932 를 develop 에 머지하고 pull, `npm ci`(루트·`web/almondyoung-storefront`·`apps/admin-web`). 머지한 순간부터 누가 배포하든 이 전환이 실린다.
- [ ] `npm run deploy:preflight -- --stage live` 를 다시 돌린다. 여기서 나온 배포 명령(빌드 동시성 포함)을 §4 에서 쓴다.

**이미지 캐시를 미리 채운다** — 중단 시간을 줄이는 단계다. 실패해도 전환은 할 수 있다.

```bash
REG=$($AWS ecr describe-repositories --repository-names sst-asset --query 'repositories[0].repositoryUri' --output text)
$AWS ecr get-login-password | docker login -u AWS --password-stdin "${REG%%/*}"
envOf() { $AWS ecs describe-task-definition --task-definition "$($AWS ecs describe-services --cluster "$CLUSTER" --services Medusa --query 'services[0].taskDefinition' --output text)" \
  --query "taskDefinition.containerDefinitions[0].environment[?name=='$1'].value" --output text; }
docker buildx build --platform linux/arm64 -f apps/medusa/Dockerfile \
  --build-arg VITE_USER_SERVICE_URL="$(envOf USER_SERVICE_URL)" --build-arg MEDUSA_BACKEND_URL="$(envOf MEDUSA_BACKEND_URL)" \
  --cache-from type=registry,ref=$REG:Medusa-cache \
  --cache-to type=registry,ref=$REG:Medusa-cache,mode=max,image-manifest=true,oci-mediatypes=true .
```

판정: 같은 명령을 한 번 더 돌리면 `RUN` 단계가 전부 `CACHED` 다. `--cache-to` 를 지원하지 않는다는 오류면 `docker buildx ls` 의 `docker-container` 빌더를 `--builder` 로 지정한다.

## 2. 멈춘다 — 중단 시작

```bash
for s in ServicesBundleA Medusa MedusaAdmin; do
  # 자동 확장이 0대를 다시 1대로 올리지 않게 먼저 멈춘다
  $AWS application-autoscaling register-scalable-target --service-namespace ecs --scalable-dimension ecs:service:DesiredCount \
    --resource-id "service/${CLUSTER##*/}/$s" \
    --suspended-state DynamicScalingInSuspended=true,DynamicScalingOutSuspended=true,ScheduledScalingSuspended=true
  $AWS ecs update-service --cluster "$CLUSTER" --service $s --desired-count 0 --query 'service.desiredCount'
done
$AWS ecs wait services-stable --cluster "$CLUSTER" --services ServicesBundleA Medusa MedusaAdmin; svc
```

판정: 셋 다 desired 0·running 0.

`ServicesBundleA` 도 멈추는 이유: Medusa 가 없는 동안 channel-adapter 가 이벤트 재시도 횟수를 다 쓰면 실패로 끝난다.

## 3. DB 를 복제한다

```bash
db copy            # 접속 0 인지 본다. 남아 있으면 누구인지 적혀 나온다
db copy --apply    # medusa → medusa_pre224
```

판정: 행 수가 같다는 ✓. **이게 없으면 §4 로 가지 않는다.**

## 4. 0대인 채로 배포한다

§1 의 점검이 보여 준 배포 명령을 그대로 친다(`deployments/lcnine/services` 에서 `npx sst deploy --stage live`).

배포가 끝나기를 다 기다릴 필요는 없다. 다른 터미널에서 `svc` 를 보다가 **Medusa·MedusaAdmin 의 태스크 정의 번호가 둘 다 바뀌면** §5 로 간다. 배포는 계속 돌게 둔다.

판정: 두 서비스 모두 새 번호 · desired **0** · running 0 · rolloutState `COMPLETED`.

- desired 가 1 로 돌아와 있으면 admin 이 이미 마이그레이션을 시작한 것이다. 복제는 끝났으므로 그대로 §5 의 판정부터 본다. store 는 다시 0 으로 내린다.
- 배포가 실패하면 §7 로 되돌린다. 마이그레이션 전이라 DB 는 손대지 않아도 된다.

## 5. admin 을 켠다 — 마이그레이션

```bash
$AWS ecs update-service --cluster "$CLUSTER" --service MedusaAdmin --desired-count 1 --query 'service.desiredCount'
LOG=$($AWS logs describe-log-groups --query "logGroups[?contains(logGroupName,'services-live')&&contains(logGroupName,'/MedusaAdmin')].logGroupName" --output text)
$AWS logs tail "$LOG" --follow --since 5m      # «Server is ready on port» 까지
```

마이그레이션 자체는 운영 DB 사본에서 33초였다(2026-12-19).

- [ ] `db verify` 가 전부 ✓
- [ ] 로그에 `"level":"error"` 가 없다
- [ ] admin-web 에서 상품 목록·상세, 쿠폰 목록, 최근 주문이 열린다(MedusaAdmin 이 답한다)

**⛔ 여기가 되돌릴 수 있는 마지막 지점이다.** 하나라도 ✗ 이고 몇 분 안에 원인을 모르겠으면 §7.

## 6. store 와 ServicesBundleA 를 켠다

```bash
$AWS ecs update-service --cluster "$CLUSTER" --service Medusa --desired-count 1 --query 'service.desiredCount'
$AWS ecs wait services-stable --cluster "$CLUSTER" --services Medusa MedusaAdmin
```

- [ ] 쇼핑몰: 로그인 → 상품 상세 → 장바구니 → 쿠폰 적용 → **무통장 주문 1건**. 주문 내역에 «입금확인중» 으로 보인다. 확인 뒤 취소한다
- [ ] 카드 주문 1건 → 취소·환불

```bash
$AWS ecs update-service --cluster "$CLUSTER" --service ServicesBundleA --desired-count 1 --query 'service.desiredCount'
$AWS ecs wait services-stable --cluster "$CLUSTER" --services ServicesBundleA
for s in ServicesBundleA Medusa MedusaAdmin; do
  $AWS application-autoscaling register-scalable-target --service-namespace ecs --scalable-dimension ecs:service:DesiredCount \
    --resource-id "service/${CLUSTER##*/}/$s" \
    --suspended-state DynamicScalingInSuspended=false,DynamicScalingOutSuspended=false,ScheduledScalingSuspended=false
done; svc
```

- [ ] 멤버십 화면이 열린다
- [ ] 위에서 낸 주문이 core 에 들어왔다
- [ ] 상품 동기화 1건: 상품 상세 «운영 노출 정책» 의 «멤버십가 비공개» 를 켰다 끈다 → 가격·옵션이 그대로다
- [ ] 쌓였던 이벤트가 줄어든다(consumer lag). `inbox_events` 에 중단 시간대의 `failed` 가 없다
- [ ] 쇼핑몰 홈·카테고리·상품 상세에 중단 중의 빈 화면이 남아 있지 않다. 남아 있으면 `POST /api/revalidate` 에 `{"tags":["products"],"paths":["/kr"]}`(`x-revalidate-secret`)
- [ ] `sst deploy` 가 끝까지 성공했다 → `npm run deploy:preflight -- --stage live --mark-deployed`
- [ ] 머지·배포 중지를 푼다

## 7. 되돌리기 (§6 전까지만)

```bash
# 1) 전부 0대로 (§2 와 같은 명령). 돌고 있는 sst deploy 가 있으면 끝나기를 기다린다
# 2) 마이그레이션이 시작됐다면 DB 를 되돌린다
db restore && db restore --apply
# 3) 새 버전이 큐에 남긴 작업을 지운다 — 이 Redis 는 Medusa 만 쓴다. 처리 전이던 Medusa 내부 이벤트도 함께 사라진다
REDIS=$(envOf REDIS_URL); docker run --rm --network host redis:7 redis-cli -u "$REDIS" --insecure FLUSHDB
# 4) §1 에서 적어 둔 옛 태스크 정의로 켠다: admin → store → ServicesBundleA
$AWS ecs update-service --cluster "$CLUSTER" --service MedusaAdmin --task-definition <옛 정의> --desired-count 1
```

- 옛 admin 도 켜질 때 `db:migrate` 를 부르지만 옛 스키마에서는 할 일이 없다.
- 🔴 **#1932 를 develop 에서 revert 한다.** 안 하면 다음 사람의 배포가 이 전환을 다시 싣는다.
- 자동 확장 멈춤을 푼다(§6).
- 원인을 찾은 뒤 `medusa_failed224` 를 지운다. 다시 시도하려면 그 이름이 비어 있어야 한다.

§6 뒤에 문제가 나오면 되돌리지 않고 고쳐서 다시 배포한다.

## 8. 배포 뒤

- [ ] Grafana 에 Medusa·MedusaAdmin 의 로그와 트레이스가 들어온다
- [ ] 옛 형식의 캐시 태그 키를 지운다: Redis 에서 `mc:tag:*` 를 `SCAN` 으로 찾아 `UNLINK`(`KEYS` 금지)
- [ ] 며칠 동안 Redis 의 `mc:*` 키 수와 MedusaAdmin 메모리를 본다. 안정되면 `services.ts` 의 MedusaAdmin `memory` 를 2 GB 로, `NODE_OPTIONS` 를 지운다
- [ ] 1주 뒤 문제가 없으면 `db drop-copy --apply` ⛔ — 복제본에는 고객 개인정보가 들어 있다. 오래 두지 않는다
- [ ] #1215 를 닫고 이 문서와 `scripts/ops/medusa-224-db.ts` 를 지운다

## 확인한 것과 못 한 것

| | |
|---|---|
| 확인 | 운영 DB 사본 마이그레이션 33초 · 배포용 arm64 이미지로 빈 DB 부팅(admin·store 모드) · 로컬 DB 에서 복제 → 2.24 마이그레이션 → 대조 → 되돌리기 |
| 코드로만 | desired 0 인 서비스는 `sst deploy` 가 1 로 되돌리지 않는다(값이 안 바뀌면 AWS 에 보내지 않는다) → §4 에서 눈으로 확인한다 |
| 못 함 | 전체 중단 시간 · 이미지 캐시가 실제로 맞는지 · 되돌린 뒤 옛 버전이 큐를 비운 Redis 로 뜨는지 |
