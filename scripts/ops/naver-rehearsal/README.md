# 네이버 점검 — 주문 읽기(#1244)·재고 전송(#1246)

## 주문 읽기 (`index.ts`)

네이버에는 시험 환경도 조회 전용 권한도 없다. 실제 스토어의 주문을 **읽기만** 해서 우리 해석이 실제 응답과 맞는지 본다.
쓰기 호출(발주확인·발송·취소 승인)은 코드가 보내기 전에 막는다(`NAVER_READ_ONLY=true` — 실행 첫 줄에 켜진다).
DB·Kafka 에 닿지 않는다.

### 준비 (사람)

1. 커머스API센터에서 «내 스토어 애플리케이션» 을 등록한다. 셀메이트가 쓰는 «API 대행사» 연동과 독립이라 셀메이트를 떼지 않는다
   (commerce-api discussions/1045). 스토어당 하나만 만들 수 있다.
2. API 그룹에서 «주문 판매자» 를 고른다(commerce-api discussions/4085). 재고 점검(`stock.ts`)과 재고 전송에는 «상품» 그룹 권한도 필요하다.
3. 호출 IP 에 이 PC 의 공인 IP 를 넣는다. 최대 3개다 — 배포 서버 몫을 남긴다.

키는 채팅·이슈·커밋에 적지 않는다.

### 실행

레포 루트에서:

```bash
NAVER_CLIENT_ID='…' NAVER_CLIENT_SECRET='…' \
  npx tsx scripts/ops/naver-rehearsal/index.ts --out=<레포 밖 디렉터리>
```

시크릿에 `$` 가 들어 있으니 작은따옴표로 감싼다. 기본은 최근 24시간이고 주문 하나에 0.5초쯤 걸린다. 많으면 `--hours=6`.

화면에는 칸 이름·건수만 나온다. 원 응답(`<out>/raw`)에는 실제 고객 정보가 있다 — 확인이 끝나면 지우고, 1번에서 넣은 PC IP 도 뺀다.

### 볼 것

| 항목 | 뜻 |
|---|---|
| `parseFailures` | 비어 있어야 한다. 있으면 `naver-order-fields.ts` 를 고친다 |
| `fields` | `productOrder.shippingMemo`·`productOption`·`packageNumber`·`initialPaymentAmount` 이름이 있는지 |
| `partialCancels` | `initial - remain` 이 실제 취소 수량과 맞는지 판매자센터와 대조 |
| `optionPrice` | `addedSeparately` 만 나와야 한다(우리 계산은 `unitPrice + optionPrice`). `unitPriceIncludesIt`·`neither` 가 나오면 단가 계산을 고친다 |
| `optionNotIdentified` | 직접입력형 옵션. 0 이 아니면 고객이 쓴 글을 어떻게 전할지 정한다 |

## 상품 하나로 재고 전송 점검 (`stock.ts`)

재고 전송을 켜기 전에, 상품 하나에서 **재고만 바뀌는지** 본다(설계 §8). `act` 를 켜면 연결된 상품 전부가 나가므로 먼저 이것으로 본다.
전송과 같은 코드(`NaverStockWriter`)로 보낸다. DB·Kafka 에 닿지 않는다. 키와 호출 IP 는 위 «준비» 와 같다.

```bash
NAVER_CLIENT_ID='…' NAVER_CLIENT_SECRET='…' \
  npx tsx scripts/ops/naver-rehearsal/stock.ts --origin=<원상품번호> --item=<옵션 ID 또는 채널상품번호> --quantity=<0~9999>
```

- `--send` 가 없으면 읽기 전용이다. 어느 재고로 보낼지(옵션·상품·못 보냄과 이유), 지금 수량, 판매 상태만 찍는다.
- `--send` 를 붙이면 **실제 스토어의 재고를 바꾼다.** 보내기 전후를 다시 조회해 바뀐 칸을 모두 찍는다.
- 바뀌어도 되는 칸은 보낸 옵션의 재고, 상품의 재고(`stockQuantity`), 판매 상태(`statusType`)뿐이다. 그 밖의 칸이 바뀌면 🔴 를 찍고 종료 코드 1 이다. 못 보내는 상품이거나 보내다 실패해도 1 이다.
- 보내지 않은 옵션의 재고가 바뀌어도 🔴 다. 그 순간 주문이 들어왔거나 다른 도구가 재고를 바꿔도 그렇게 나온다. 주문을 확인하고 다시 해 본다.
- 보낸 뒤 다시 조회하지 못해도 1 이다. 재고가 이미 바뀌었을 수 있으니 판매자센터에서 확인한다.
- 셸에 `NAVER_READ_ONLY=true` 가 있으면 `--send` 를 거절한다(종료 코드 2).
- 옵션 상품과 옵션 없는 상품을 하나씩, 0 → 원래 수량 순서로 해 본다. 끝나면 수량이 원래대로인지 확인한다.
