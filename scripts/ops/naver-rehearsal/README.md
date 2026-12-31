# 네이버 읽기 점검 (#1244)

네이버에는 시험 환경도 조회 전용 권한도 없다. 실제 스토어의 주문을 **읽기만** 해서 우리 해석이 실제 응답과 맞는지 본다.
쓰기 호출(발주확인·발송·취소 승인)은 코드가 보내기 전에 막는다(`NAVER_READ_ONLY=true` — 실행 첫 줄에 켜진다).
DB·Kafka 에 닿지 않는다.

## 준비 (사람)

1. 커머스API센터에서 «내 스토어 애플리케이션» 을 등록한다. 셀메이트가 쓰는 «API 대행사» 연동과 독립이라 셀메이트를 떼지 않는다
   (commerce-api discussions/1045). 스토어당 하나만 만들 수 있다.
2. API 그룹에서 «주문 판매자» 를 고른다(commerce-api discussions/4085).
3. 호출 IP 에 이 PC 의 공인 IP 를 넣는다. 최대 3개다 — 배포 서버 몫을 남긴다.

키는 채팅·이슈·커밋에 적지 않는다.

## 실행

레포 루트에서:

```bash
NAVER_CLIENT_ID='…' NAVER_CLIENT_SECRET='…' \
  npx tsx scripts/ops/naver-rehearsal/index.ts --out=<레포 밖 디렉터리>
```

시크릿에 `$` 가 들어 있으니 작은따옴표로 감싼다. 기본은 최근 24시간이고 주문 하나에 0.5초쯤 걸린다. 많으면 `--hours=6`.

화면에는 칸 이름·건수만 나온다. 원 응답(`<out>/raw`)에는 실제 고객 정보가 있다 — 확인이 끝나면 지우고, 1번에서 넣은 PC IP 도 뺀다.

## 볼 것

| 항목 | 뜻 |
|---|---|
| `parseFailures` | 비어 있어야 한다. 있으면 `naver-order-fields.ts` 를 고친다 |
| `fields` | `productOrder.shippingMemo`·`productOption`·`packageNumber`·`initialPaymentAmount` 이름이 있는지 |
| `partialCancels` | `initial - remain` 이 실제 취소 수량과 맞는지 판매자센터와 대조 |
| `optionPrice` | `addedSeparately` 만 나와야 한다(우리 계산은 `unitPrice + optionPrice`). `unitPriceIncludesIt`·`neither` 가 나오면 단가 계산을 고친다 |
| `optionNotIdentified` | 직접입력형 옵션. 0 이 아니면 고객이 쓴 글을 어떻게 전할지 정한다 |
