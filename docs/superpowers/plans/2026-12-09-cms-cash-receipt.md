# 효성 CMS 현금영수증 API 발급 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 효성 CMS 자동이체 출금분에 효성 현금영수증 API 로 영수증을 발급하고, 환불에 맞춰 취소·재발급하며, 자동으로 못 맞춘 건을 관리자에게 보여 준다.

**Architecture:** wallet 의 `cash_receipts` 를 토스와 같이 쓰고 `provider` 로 나눈다. 효성 발급·취소는 새 `HyosungCashReceiptManager` 한 곳이 기록 → 보내기 → 확정 순서로 처리하고, 영수증 ID 하나를 끝까지 같은 요청의 키로 쓴다. 환불 쪽 연결은 기존 `CashReceiptsService.cancelForRefund` 의 발급처 분기 하나, 출금 쪽 연결은 `handleWithdrawalSuccess` 커밋 뒤 한 줄이다.

**Tech Stack:** NestJS, Drizzle(postgres.js), `@app/cron-once`, `@app/authorization`, Next.js(admin-web·wallet-web), jest.

**Spec:** `docs/superpowers/specs/2026-12-09-cms-cash-receipt-design.md`

## Global Constraints

- 효성 명세서(FMS-TE-0045) 원문·PDF 는 레포·이슈·PR·커밋에 넣지 않는다. 문서 번호와 필드 이름만 쓴다.
- 부가세 = `Math.round(total / 11)`, 공급가 = total − 부가세, 봉사료 0. 4,990 → 4,536 + 454.
- 효성 회원 등록·수정에는 언제나 `receiptFlag: 'N'` 을 보낸다. 번호는 `cms_members.cash_receipt_number` 에만 둔다.
- 영수증 ID 는 20자, 영문·숫자·`-_()` 만. 같은 영수증을 다시 보낼 때는 반드시 같은 ID, 새 발급은 반드시 새 ID.
- 효성 호출 중에는 DB 행을 잠그지 않는다. 잠금은 기록·확정 트랜잭션 안에서만.
- 발급 스위치 환경변수 `HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED`. `'true'` 가 아니면 새 발급만 하지 않는다(취소·결과 모름 해결·대사는 돈다).
- 크론은 `@CronOnce`. 테스트는 `npx jest <경로> --maxWorkers=2`. 마지막에 `npm run type-check` 0.
- 커밋은 사용자가 시킬 때만. 커밋 메시지에 Claude 공동저자 줄을 넣지 않는다. 문구에 특수 인용부호(겹꺾쇠·낫표)를 쓰지 않는다. 주석에 이슈 번호를 달지 않는다.
- 금액 대상(목표 금액) = 출금 charge 금액 − 그 charge 의 SUCCEEDED 환불 합계.

## Review Focus

1. 발급 결과 모름 상태에서 환불이 들어온 경우: 발급을 먼저 확정하고 목표에 맞춰야 한다. 발급 행이 PENDING 인데 새 발급을 만들면 안 된다. (Task 5 테스트 `pending issue then refund`)
2. 효성 단건 조회가 404 가 아니라 200 + 빈 몸이나 다른 코드로 없음을 알릴 수 있다. 없음으로 확신하지 못하면 다시 보내지 말고 결과 모름으로 둔다. (Task 4 테스트 `lookup ambiguous keeps pending`)
3. 같은 출금 성공이 두 번 처리되는 경우(폴러 재실행): 발급 행은 하나만 생긴다. (Task 4 테스트 `issueForWithdrawal twice creates one row`)
4. 이체했어요를 두 번 누르거나 첫 호출이 wallet 에서 중간에 죽은 경우: wallet 환불은 한 번만 SUCCEEDED 로 남는다. (Task 8 테스트 `resumes pending manual refund`)
5. 번호가 나중에 지워진 회원: 이미 발급된 영수증의 취소는 계속 되어야 한다(번호는 행에 고정돼 있다). (Task 5 테스트 `cancel works after member number cleared`)

---

### Task 1: DB 변경과 계산 함수

**Files:**
- Modify: `apps/wallet/src/schema.ts` (enum :81, `cashReceipts` :488-530, `cmsMembers` :783)
- Create: `apps/wallet/drizzle/<timestamp>_hyosung-cash-receipts.sql` (생성)
- Create: `apps/wallet/src/cash-receipts/hyosung/hyosung-receipt-values.ts`
- Test: `apps/wallet/src/cash-receipts/hyosung/hyosung-receipt-values.spec.ts`

**Interfaces:**
- Produces:
  - `splitVat(total: number): { supplyAmount: number; vatAmount: number; serviceAmount: 0; totalAmount: number }`
  - `newHyosungReceiptId(rowId: string, now: Date): string` (KST `YYYYMMDD` + `rowId` 하이픈 뺀 앞 12자)
  - `receiptTypeFromNumber(n: string): '소득공제' | '지출증빙'` (10자리 사업자번호면 지출증빙, 그 외 소득공제. 기존 `cms/payer-number.ts` 의 판별 함수를 재사용)
  - 스키마: `cashReceiptProviderEnum = pgEnum('cash_receipt_provider', ['TOSS','HYOSUNG_CMS'])`, `cashReceipts.provider`(notNull default `'TOSS'`), `providerReceiptId`, `supplyAmount`, `vatAmount`, `replacesReceiptId`, `attentionReason`, `attentionAt`, `attemptCount`(default 0), `lastAttemptAt`, `cmsMembers.cashReceiptNumber`, `cash_receipt_status` 에 `'PENDING'`
  - 대사 표 `hyosungCashReceiptAudits = pgTable('hyosung_cash_receipt_audits', { providerReceiptId: varchar(20) PK, receiptId: uuid null, reason: varchar(32), hyosungStatus: varchar(20) null, hyosungAmount: integer null, foundAt: timestamptz, resolvedAt: timestamptz null })`

- [ ] **Step 1: 실패하는 테스트**

```ts
expect(splitVat(4990)).toEqual({ supplyAmount: 4536, vatAmount: 454, serviceAmount: 0, totalAmount: 4990 });
expect(splitVat(49900)).toEqual({ supplyAmount: 45364, vatAmount: 4536, serviceAmount: 0, totalAmount: 49900 });
expect(splitVat(898)).toEqual({ supplyAmount: 816, vatAmount: 82, serviceAmount: 0, totalAmount: 898 });
const id = newHyosungReceiptId('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', new Date('2026-12-08T16:00:00Z'));
expect(id).toBe('202612090193a1b2c3d4');
expect(id).toMatch(/^[A-Za-z0-9\-_()]{1,20}$/);
expect(receiptTypeFromNumber('01012345678')).toBe('소득공제');
expect(receiptTypeFromNumber('1234567890')).toBe('지출증빙');
```

- [ ] **Step 2: `npx jest apps/wallet/src/cash-receipts/hyosung --maxWorkers=2` → FAIL(모듈 없음)**
- [ ] **Step 3: 함수 구현.** KST 날짜는 `cms/cms-date.util.ts` 에 있는 KST 포맷 함수를 쓴다.
- [ ] **Step 4: 스키마 수정.** 부분 유니크 `uq_cash_receipts_active_charge` 조건을 `status IN ('PENDING','ISSUED')` 로, `uniqueIndex('uq_cash_receipts_provider_receipt_id').on(providerReceiptId)` 추가, 확인 필요 목록용 `index('idx_cash_receipts_attention').on(attentionAt)`.
- [ ] **Step 5: `npm run db:generate:wallet -- --name hyosung-cash-receipts`.** 생성 SQL 에 DROP 이 인덱스 재생성 말고는 없는지 본다. `ALTER TYPE ... ADD VALUE 'PENDING'` 이 같은 파일에서 그 값을 쓰는 인덱스보다 앞서 있으면 postgres 가 거절하므로(새 enum 값은 같은 트랜잭션에서 못 쓴다), 인덱스 조건은 `status::text IN ('PENDING','ISSUED')` 로 써서 피한다.
- [ ] **Step 6: 테스트 PASS, 로컬 DB 에 `npm run db:migrate -- --stage dev --deployment lcnine-services --yes` 적용 확인**
- [ ] **Step 7: 커밋(사용자 지시 후)** `schema.ts` + `drizzle/` + 새 파일 한 커밋.

### Task 2: 효성 현금영수증 API 클라이언트

**Files:**
- Modify: `apps/wallet/src/cms/cms-api.client.ts`
- Test: `apps/wallet/src/cms/cms-api.client.spec.ts`

**Interfaces:**
- Produces:

```ts
export interface HyosungCashReceipt {
  cashReceiptId: string; status?: string; receiptNumber?: string;
  supplyAmount?: number; vatAmount?: number; serviceAmount?: number; totalAmount?: number;
  receiptDate?: string; receiptApprovalNumber?: string | null; receiptPurpose?: string | null;
  cancel?: { date?: string | null; approvalNumber?: string | null; reason?: string | null };
  result?: { flag?: string | null; code?: string | null; message?: string | null };
}
issueCashReceipt(dto: { cashReceiptId: string; receiptNumber: string; supplyAmount: number; vatAmount: number; serviceAmount: number; totalAmount: number }): Promise<CmsApiResult<{ cashReceipt: HyosungCashReceipt }>>
cancelCashReceipt(cashReceiptId: string, cancelReason: '현금결제취소' | '오류발급' | '기타'): Promise<CmsApiResult<{ cashReceipt: HyosungCashReceipt }>>
getCashReceipt(cashReceiptId: string): Promise<CmsApiResult<{ cashReceipt: HyosungCashReceipt }>>
listCashReceipts(fromYmd: string, toYmd: string): Promise<CmsApiResult<HyosungCashReceipt[]>>
```

- 호스트는 기존 `apiUrl`(운영 `api.hyosungcms.co.kr`). 경로 `/v1/custs/{custId}/cash-receipts...`. 기간 조회는 `/v1/custs/` 로 부르고, 응답 배열은 `cashReceipts ?? agreementAgents ?? []` 로 읽는다(문서 오타 두 곳, 테스트 서버에서 확정).

- [ ] **Step 1: 실패하는 테스트.** `fetch` 를 갈아 끼워 URL·메서드·본문을 확인한다.

```ts
await client.issueCashReceipt({ cashReceiptId: 'R1', receiptNumber: '01012345678', supplyAmount: 4536, vatAmount: 454, serviceAmount: 0, totalAmount: 4990 });
expect(fetchMock).toHaveBeenCalledWith('https://api.hyosungcms.co.kr/v1/custs/cust01/cash-receipts', expect.objectContaining({ method: 'POST' }));
await client.cancelCashReceipt('R1', '현금결제취소');
expect(lastBody()).toEqual({ cancelReason: '현금결제취소' });
// 기간 조회: 두 배열 이름 모두 읽힌다
expect((await client.listCashReceipts('20261201', '20261209'))).toEqual({ ok: true, data: [receiptA] }); // { cashReceipts: [receiptA] }
expect((await client.listCashReceipts('20261201', '20261209'))).toEqual({ ok: true, data: [receiptA] }); // { agreementAgents: [receiptA] }
```

- [ ] **Step 2: FAIL 확인 → Step 3: 구현(기존 `post`/`get` 재사용) → Step 4: PASS**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 3: 회원 번호는 우리 DB 에, 효성에는 언제나 N

**Files:**
- Modify: `apps/wallet/src/cms/cms-receipt-fields.ts`, `apps/wallet/src/cms/cms-member.service.ts:53,172`
- Test: `apps/wallet/src/cms/cms-receipt-fields.spec.ts`, `apps/wallet/src/cms/cms-member.service.spec.ts`(없으면 생성)

**Interfaces:**
- Produces: `cashReceiptNumberUpdate(input: string | null | undefined): { cashReceiptNumber?: string | null }` — `undefined` 면 `{}`(그대로), `''`·`null` 이면 `{ cashReceiptNumber: null }`, 값이면 `{ cashReceiptNumber: input }`. `cmsReceiptFields` 는 지우고 효성 호출에는 `{ receiptFlag: 'N' }` 를 직접 넣는다.

- [ ] **Step 1: 실패하는 테스트**

```ts
expect(cashReceiptNumberUpdate(undefined)).toEqual({});
expect(cashReceiptNumberUpdate('')).toEqual({ cashReceiptNumber: null });
expect(cashReceiptNumberUpdate('01012345678')).toEqual({ cashReceiptNumber: '01012345678' });
// cms-member.service: 등록·수정 모두 효성 본문에 receiptFlag 'N', receiptNumber 없음
expect(cmsApi.createMember).toHaveBeenCalledWith(expect.objectContaining({ receiptFlag: 'N' }));
expect(cmsApi.createMember.mock.calls[0][0]).not.toHaveProperty('receiptNumber');
expect(insertedMember.cashReceiptNumber).toBe('01012345678');
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 4: 발급 (기록 → 보내기 → 확정, 결과 모름 해결)

**Files:**
- Create: `apps/wallet/src/cash-receipts/hyosung/hyosung-cash-receipt.manager.ts`
- Test: `apps/wallet/src/cash-receipts/hyosung/hyosung-cash-receipt.manager.spec.ts`
- Modify: `apps/wallet/src/cash-receipts/cash-receipts.module.ts`(또는 이 서비스가 등록된 모듈) provider 등록

**Interfaces:**
- Consumes: Task 1 함수·스키마, Task 2 클라이언트.
- Produces:

```ts
class HyosungCashReceiptManager {
  issueForWithdrawal(withdrawalId: string): Promise<void>;        // 발급 대상이 아니면 조용히 끝
  reconcileCharge(chargeId: string): Promise<void>;               // Task 5
  resolvePending(limit?: number): Promise<{ scanned: number }>;   // 크론(Task 6)
  sweepMissedIssues(limit?: number): Promise<{ scanned: number }>;// 크론(Task 6)
}
type HyosungOutcome = { kind: 'issued' | 'canceled'; data: HyosungCashReceipt } | { kind: 'rejected'; code: string; message: string } | { kind: 'unknown' } | { kind: 'not_found' };
```

상태 판정은 이 파일 안 한 함수가 한다:
- 응답 `status === '발급 완료'` → issued, `'취소 완료'` → canceled
- HTTP 4xx(인증 오류 `CMS_PROVIDER_AUTH_FAILED` 제외) 또는 `result.flag === 'N'` → rejected
- 단건 조회 404 → not_found. 그 밖(네트워크 503, 5xx, 인증 오류, 모르는 status) → unknown

흐름:
1. 기록 트랜잭션: 출금 행, charge, `cms_members`(`cmsWithdrawals.cmsMemberId` = `cmsMembers.cmsMemberId`) 를 읽는다. 번호 없음·스위치 꺼짐이면 끝. 목표 금액 ≤ 0 이면 끝. 이 charge 에 PENDING·ISSUED 행이 있으면 끝(부분 유니크와 같은 판정, 충돌 시 유니크 위반도 끝으로 본다). 새 행 `PENDING`, `provider='HYOSUNG_CMS'`, `providerReceiptId=newHyosungReceiptId(id, now)`, 금액·공급가·부가세·번호·`type` 고정.
2. 트랜잭션 밖에서 `issueCashReceipt`.
3. 확정 트랜잭션: 행을 `FOR UPDATE` 로 잠그고 아직 PENDING 일 때만 issued → ISSUED(`receiptKey` 에 승인번호, `issuedAt`, 응답의 `receiptPurpose` 로 `type` 덮기), rejected → FAILED + `attentionReason='ISSUE_REJECTED'`·`attentionAt`, unknown → `attemptCount+1`, `lastAttemptAt` 만.
4. `resolvePending`: PENDING 효성 행을 `lastAttemptAt` 오래된 순으로 골라 `getCashReceipt` → issued/canceled 면 그대로 확정, not_found 면 같은 ID 로 `issueCashReceipt` 다시, unknown 이면 시도만 센다. 생성 3일이 지나도 PENDING 이면 `attentionReason='OUTCOME_UNKNOWN'`(재시도는 계속).
5. `sweepMissedIssues`: 출금 SUCCEEDED, 회원 번호 있음, 그 charge 에 효성 영수증 행이 하나도 없음, 출금 갱신 14일 안 → `issueForWithdrawal`.

- [ ] **Step 1: 실패하는 테스트**(효성 클라이언트는 목, DB 는 wallet 기존 단위 테스트 방식 그대로)

```ts
it('issues and settles ISSUED', ...)               // 4,990 출금 → 행 ISSUED, supply 4536 vat 454, 효성 호출 1번
it('no number → no row, no call', ...)
it('switch off → no row, no call', ...)
it('rejected → FAILED with attention ISSUE_REJECTED', ...)
it('unknown keeps PENDING and counts attempt', ...)
it('issueForWithdrawal twice creates one row', ...) // 두 번째 호출은 효성 호출 0
it('resolvePending: lookup found → ISSUED without resend', ...)
it('resolvePending: not_found → resend with the SAME cashReceiptId', ...)
it('lookup ambiguous keeps pending', ...)           // 조회가 503 → 재전송 0, PENDING 유지
it('pending over 3 days gets OUTCOME_UNKNOWN and keeps retrying', ...)
it('settle ignores a row no longer PENDING', ...)   // 확정 직전 다른 호출이 ISSUED 로 바꿨으면 아무것도 안 함
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 5: 환불에 맞추기 (취소 → 재발급)

**Files:**
- Modify: `apps/wallet/src/cash-receipts/hyosung/hyosung-cash-receipt.manager.ts`
- Modify: `apps/wallet/src/cash-receipts/cash-receipts.service.ts:222` (`cancelForRefund` 맨 앞 분기)
- Test: 같은 manager spec, `cash-receipts.service.spec.ts`

**Interfaces:**
- Produces: `reconcileCharge(chargeId)` 실제 동작. 취소 표식은 `requestPayload.hyosungCancel = { requestedAt: string }`.

흐름(`reconcileCharge`):
1. 이 charge 의 PENDING 효성 행이 있으면 `resolvePending` 과 같은 해결을 그 행에 먼저 한다. 그래도 PENDING 이면 끝(다음 크론).
2. 잠금 트랜잭션: ISSUED 효성 행과 목표 금액을 읽는다. 행 금액 == 목표면 끝. 표식이 없으면 표식을 남기고 커밋.
3. 트랜잭션 밖 `cancelCashReceipt(id, '현금결제취소')`.
4. 확정: 표식이 그대로일 때만. canceled → CANCELED, `canceledAmount=amount`, `canceledAt`, 표식 삭제. rejected → 표식 삭제 + `attentionReason='CANCEL_REJECTED'`. unknown → 표식 유지, 시도 수만.
5. 표식이 남은 행을 다시 만나면 `getCashReceipt` 로 `취소 완료` 확인 후 확정, `발급 완료` 면 같은 ID 로 취소 재전송.
6. CANCELED 확정 뒤 목표 > 0 이면 새 행(새 ID, `replacesReceiptId`=앞 행)으로 Task 4 발급 흐름. 번호·`type` 은 앞 행 값을 쓴다(회원 번호가 지워져도 재발급된다).

`cancelForRefund` 분기: 첫 줄에서 이 charge(legIds) 의 효성 행(PENDING·ISSUED, 또는 표식 있는 행)이 있으면 `hyosungManager.reconcileCharge(chargeId)` 후 return. 토스 경로는 손대지 않는다.

- [ ] **Step 1: 실패하는 테스트**

```ts
it('full refund cancels, no reissue', ...)                 // 4,990 환불 4,990 → CANCELED, 새 행 없음
it('partial refund cancels then reissues 898', ...)        // 새 행 amount 898, supply 816 vat 82, replacesReceiptId=앞 행, 새 ID
it('same reconcile twice does nothing second time', ...)   // 효성 호출 수 그대로
it('two concurrent reconciles send one cancel', ...)       // 표식으로 두 번째가 물러남
it('cancel unknown keeps marker; next run looks up and settles', ...)
it('cancel rejected → CANCEL_REJECTED attention, no reissue', ...)
it('pending issue then refund', ...)                       // PENDING 발급 확정 → 취소 → 재발급 순서
it('cancel works after member number cleared', ...)
it('cancelForRefund routes HYOSUNG rows to manager and leaves toss path untouched', ...)
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS(기존 `cash-receipts.service.spec.ts` 포함)**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 6: 출금 성공 연결과 10분 크론

**Files:**
- Modify: `apps/wallet/src/cms/cms-settlement-poller.service.ts` (`handleWithdrawalSuccess` 의 트랜잭션 커밋 뒤, auto-capture 앞)
- Create: `apps/wallet/src/cash-receipts/hyosung/hyosung-cash-receipt.job.ts`
- Test: `cms-settlement-poller.service.spec.ts`, `hyosung-cash-receipt.job.spec.ts`

**Interfaces:**
- Consumes: `issueForWithdrawal`, `resolvePending`, `sweepMissedIssues`, `reconcileCharge`.

- 폴러: `await this.hyosungCashReceipts.issueForWithdrawal(withdrawal.id).catch(log)` — 실패가 정산·캡처를 막지 않는다. intent 가 CANCELED·FAILED 인 분기에서는 부르지 않는다.
- 크론 `@CronOnce('0 */10 * * * *', { name: 'hyosung-cash-receipt-resolve' })`: `resolvePending(50)` → 표식 남은 행의 `reconcileCharge` → `sweepMissedIssues(50)`. 각각 try/catch 로 다음 단계를 막지 않는다.

- [ ] **Step 1: 실패하는 테스트**

```ts
it('success path calls issueForWithdrawal after commit', ...)
it('issue failure does not stop auto-capture', ...)
it('canceled intent branch never issues', ...)
it('job runs resolve, reconcile, sweep even if one throws', ...)
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS, `libs/cron-once/src/guards/cron-once-guard.spec.ts` 도 PASS**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 7: 매일 06:00 대사

**Files:**
- Create: `apps/wallet/src/cash-receipts/hyosung/hyosung-cash-receipt-audit.ts` (비교 순수 함수)
- Modify: `hyosung-cash-receipt.job.ts` (두 번째 크론)
- Test: `hyosung-cash-receipt-audit.spec.ts`

**Interfaces:**
- Produces: `auditReceipts(ours: CashReceipt[], theirs: HyosungCashReceipt[], targets: Map<string, number>): Array<{ receiptId: string | null; providerReceiptId: string; reason: 'STATUS_MISMATCH' | 'ONLY_AT_HYOSUNG' | 'AMOUNT_MISMATCH' }>`
- 크론 `@CronOnce('0 0 6 * * *', { name: 'hyosung-cash-receipt-audit' })`, 시간대는 기존 `@CronOnce` 사용처와 같게 `Asia/Seoul`. 최근 14일 `listCashReceipts` 와 우리 효성 행을 비교해 결과를 `hyosung_cash_receipt_audits` 에 upsert 한다(Task 1 에서 만든 표). 이번 대사에서 사라진 발견은 `resolvedAt` 을 찍는다. 효성에만 있는 영수증은 우리 charge 가 없어 `cash_receipts` 에 넣을 수 없기 때문에 이 표를 따로 둔다.
- 마지막 대사 시각은 같은 표가 아니라 크론 실행 기록(`cron_runs`)에서 읽는다.

- [ ] **Step 1: 실패하는 테스트**

```ts
expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '취소 완료', 4990)], t)).toEqual([{ receiptId: 'row1', providerReceiptId: 'R1', reason: 'STATUS_MISMATCH' }]);
expect(auditReceipts([], [hy('R9', '발급 완료', 4990)], t)).toEqual([{ receiptId: null, providerReceiptId: 'R9', reason: 'ONLY_AT_HYOSUNG' }]);
expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '발급 완료', 4990)], new Map([['charge1', 898]]))).toEqual([{ receiptId: 'row1', providerReceiptId: 'R1', reason: 'AMOUNT_MISMATCH' }]);
expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '발급 완료', 4990)], new Map([['charge1', 4990]]))).toEqual([]);
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS**
- [ ] **Step 5: 크론 테스트 추가: `finding disappears next run → resolvedAt set`, PASS**
- [ ] **Step 6: 커밋(사용자 지시 후)**

### Task 8: 이체했어요를 wallet 에도 기록 (wallet + membership)

**Files:**
- Modify: `apps/wallet/src/refunds/refunds.service.ts` (새 메서드), `apps/wallet/src/payment-intents/payment-intents.controller.ts` (새 라우트)
- Modify: `apps/membership/src/services/billing/payment-client.service.ts`, `apps/membership/src/services/subscription-cancellation.service.ts:509-589`
- Test: `apps/wallet/src/refunds/record-settled-manual-refund.spec.ts`, `apps/membership/src/services/subscription-cancellation.service.spec.ts`

**Interfaces:**
- wallet: `RefundsService.recordSettledManualRefund(intentId: string, dto: { amount: number; reference: string; reasonMessage?: string }): Promise<{ recorded: boolean; refunds: Refund[] }>`
  - 결제수단이 `CMS_BATCH` 가 아니면 `{ recorded: false, refunds: [] }` (토스 등은 지금처럼 membership 에만 남는다).
  - `reasonCode = 'MEMBERSHIP_MANUAL_TRANSFER:' + reference` 인 환불이 이미 있으면 새로 만들지 않고, 그중 MANUAL PENDING 만 `confirmManual` 하고 돌려준다.
  - 없으면 `createByIntent(intentId, { amount, kind: 'SUBSCRIPTION_FEE', reasonCode, reasonMessage, allowMembershipRefund: true, execution: 'MANUAL' })` 후 PENDING 행마다 `confirmManual`. 영수증은 `confirmManual` 이 부르는 기존 환불 성공 경로(`cancelCashReceiptBestEffort`)가 맞춘다. 그 경로가 `confirmManual` 에 없으면 거기에 `cancelCashReceiptBestEffort(charge.id)` 를 더한다.
- 라우트: `@KeyAuthRoute() @Post(':id/refund/manual-settled') @HttpCode(200)`, 본문 `{ amount: number(>0 정수); reference: string(≤64); reasonMessage?: string }`.
- membership: `PaymentClientService.recordSettledManualRefund(intentId, amount, contractId): Promise<{ recorded: boolean }>` — 헤더 `Idempotency-Key: membership:manual-refund:${contractId}`, 본문 `reference: contractId`.
- `markManualRefundCompleted`: 마지막 `recordRefundOutcome` 바로 앞에서 `contract.lastPaymentIntentId` 가 있으면 wallet 호출. 실패하면 throw(기록 안 함). 이미 PG 로 나간 분기(`PG_REFUND_ALREADY_SETTLED`)는 부르지 않는다.

- [ ] **Step 1: 실패하는 테스트**

```ts
// wallet
it('CMS intent: creates MANUAL refund and confirms it SUCCEEDED', ...)
it('non-CMS intent: recorded false, no refund row', ...)
it('resumes pending manual refund', ...)        // 같은 reference 로 PENDING 행 있음 → 새 행 없이 확정
it('second call returns same SUCCEEDED rows, no new row', ...)
// membership
it('does not record completion when wallet call fails', ...)
it('records completion after wallet call succeeds', ...)
it('sends Idempotency-Key membership:manual-refund:<contractId>', ...)
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS, `route-classification.spec.ts` 도 PASS**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 9: 관리자 API (확인 필요 목록·건수·다시 맞추기)

**Files:**
- Modify: `apps/wallet/src/admin/cash-receipts-admin.controller.ts`
- Modify: `hyosung-cash-receipt.manager.ts` (`listAttention`, `countAttention`, `retry`)
- Test: `apps/wallet/src/admin/cash-receipts-admin.controller.spec.ts`(생성), manager spec

**Interfaces:**
- `GET /v1/admin/cash-receipts/attention?reason=` `@RequirePermission('payment.payment.read')` — `cash_receipts.attentionAt` 있는 행과 `hyosung_cash_receipt_audits` 의 `resolvedAt` 없는 행을 합친다 → `{ data: Array<{ receiptId: string | null; providerReceiptId: string; userId: string | null; paymentDate: string; chargeAmount: number; refundedAmount: number; ours: { status: string; amount: number } | null; theirs: { status: string; amount: number } | null; reason: 'ISSUE_REJECTED' | 'CANCEL_REJECTED' | 'OUTCOME_UNKNOWN' | 'STATUS_MISMATCH' | 'ONLY_AT_HYOSUNG' | 'AMOUNT_MISMATCH'; reasonMessage: string | null; lastAttemptAt: string | null; attemptCount: number; autoRetrying: boolean }>; lastAuditAt: string | null }`. 고객 현금영수증 번호는 응답에 넣지 않는다(그래서 `@PiiResponse` 불필요).
- `GET /v1/admin/cash-receipts/attention/count` `payment.payment.read` → `{ count: number }`
- `POST /v1/admin/cash-receipts/:receiptId/retry` `@RequirePermission('payment.payment.write')` → `attentionReason`·`attentionAt` 을 지우고 `getCashReceipt` 로 상태를 다시 읽어 확정한 뒤 `reconcileCharge`. FAILED 발급 행이면 회원의 현재 번호로 새 행(새 ID)을 만들어 발급한다. `autoRetrying`(OUTCOME_UNKNOWN) 행은 409. 대사 발견(`receiptId` 없음 포함)은 `POST /v1/admin/cash-receipts/audits/:providerReceiptId/retry` 로 받아 `getCashReceipt` 결과가 우리 기록과 맞으면 `resolvedAt` 을 찍고, 우리 행이 있으면 `reconcileCharge` 까지 한다.
- 새 권한 키는 만들지 않는다. 기존 `payment.payment.write` 설명에 현금영수증 발행이 이미 들어 있다.

- [ ] **Step 1: 실패하는 테스트**

```ts
it('lists only rows with attentionAt, newest attention first', ...)
it('count matches list length', ...)
it('retry clears attention and reconciles', ...)
it('retry on OUTCOME_UNKNOWN is 409', ...)
it('audit retry resolves when hyosung now matches', ...)
it('retry on FAILED issue reissues with a new id and current member number', ...)
it('response has no receipt number field', ...)
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS, `route-classification.spec.ts` PASS**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 10: 관리자 화면과 메인 오늘의 할 일

**Files:**
- Create: `apps/admin-web/src/app/(admin)/payments/cash-receipts/page.tsx`, `cash-receipt-attention.tsx`
- Modify: `apps/admin-web/src/lib/api/domains/wallet/index.ts`, `apps/admin-web/src/lib/services/wallet/query-keys.ts`, 뮤테이션 훅 파일(같은 폴더의 기존 wallet 훅 옆)
- Modify: `apps/admin-web/src/lib/utils/menu.ts:855` 근처(환불 신청 관리 다음), `apps/admin-web/src/lib/auth/screen-access.ts:176` 근처, `apps/admin-web/src/lib/pii/pii-screens.ts:113` 근처
- Modify: `apps/admin-web/src/features/main/template/MainTemplate.tsx:84,165`
- Test: `cash-receipt-attention.spec.tsx`, 기존 게이트 스펙들

**Interfaces:**
- Consumes: Task 9 API.
- 화면 경로 `/payments/cash-receipts`, 메뉴 이름 "현금영수증 확인", `screen-access` 는 `any('payment.payment.read')`, `PII_SCREENS` 는 `'/payments/cash-receipts': CUSTOMER_MIXED` (이름을 `useUserNames` 로 그린다).
- 훅 `useRetryCashReceipt` 에 `permission = 'payment.payment.write'`, 버튼은 `run={useRetryCashReceipt}`.
- 메인: `useCashReceiptAttentionCount()` 를 `refundRequests` 옆에 두고 칩 `{ id: 'cash-receipts', tone: 'etc', label: '현금영수증', second 없이 hint: '확인 필요', href: '/payments/cash-receipts' }` 를 `refund-requests` 바로 뒤에 넣는다. 권한 없으면 다른 칩처럼 `hiddenReason`.
- 문구는 시안 그대로:
  - 제목 "현금영수증 확인 필요 (효성 CMS)", 안내 세 줄, 필터 "전체 / 효성이 거절 / 결과 모름 / 효성과 다름"
  - 열: 로그인 아이디, 성명, 출금일, 받은 금액, 우리 기록, 효성 기록, 사유, 마지막 시도, 처리
  - `autoRetrying` 행 처리 칸: "자동 재시도 중" / "10분마다", 버튼 없음. 그 밖: "다시 맞추기" 버튼(#1c84c6)
  - 확인 창 제목 "현금영수증을 다시 맞출까요?", 끝 문장 "고객에게 돈이 오가지는 않아요. 영수증 기록만 바뀌어요."
  - 셀 `white-space: nowrap`, 색 배지 없이 굵은 글자 + 회색 설명

- [ ] **Step 1: 실패하는 테스트**

```tsx
it('shows auto retry text instead of button for OUTCOME_UNKNOWN', ...)
it('filter pills filter rows by reason group', ...)
it('retry button opens confirm dialog with amounts', ...)
it('main chip links to /payments/cash-receipts with count', ...)
```

- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: `npm run test:admin-web -- cash-receipt screen-access pii-screens mutation-guard MainTemplate` PASS**
- [ ] **Step 5: 로컬 빌드 모드로 띄워 화면을 열어 보고 시안과 비교(스크린샷)**
- [ ] **Step 6: 커밋(사용자 지시 후)**

### Task 11: wallet-web 번호 입력 되살리기

**Files:**
- Modify: `apps/wallet-web/app/pay/[intentId]/billing-setup/billing-setup-form.tsx:63`, `apps/wallet-web/app/billing-change/billing-change-form.tsx:97`, 확인 단계 컴포넌트(`components/cms-account-fields.tsx`)
- Test: 해당 폼 스펙(있으면), 없으면 `resolveCashReceiptNumber` 단위 테스트

- 주석 처리된 `formData.append('cashReceiptNumber', resolveCashReceiptNumber(details))` 와 확인 단계의 입력을 되살린다. 문구는 "현금영수증 발급"으로 쓰고 "지출증빙 발급"을 약속하지 않는다.

- [ ] **Step 1: 실패하는 테스트**: 번호를 넣으면 폼 데이터에 `cashReceiptNumber` 가 실린다, 비우면 빈 문자열이 실린다(수정 화면에서 번호 지우기).
- [ ] **Step 2: FAIL → Step 3: 구현 → Step 4: PASS**
- [ ] **Step 5: 커밋(사용자 지시 후)**

### Task 12: 마무리 검증

- [ ] `npm run type-check` → 에러 0
- [ ] 바뀐 앱 스펙: `npx jest apps/wallet apps/membership libs/authorization libs/cron-once --maxWorkers=2` → 실패 0
- [ ] 효성 테스트 서버(공인 IP 등록 뒤, 테스트 이용기관): 발급 → 단건 조회 → 취소 → 기간 조회, 같은 ID 재발급 응답, 없는 ID 조회 응답 코드, 기간 조회 경로·배열 이름 확인. 결과로 Task 2·4 의 판정 상수를 고친다.
- [ ] 이슈 #1722 에 문서 번호와 요약만 남긴다(명세 원문 금지).

## 배포 (사용자가 시킬 때)

expand 라 `wallet db:migrate` → wallet 배포(스위치 꺼짐) → membership → admin-web → 스위치 켜기 + wallet-web. 켜기 전에 Task 12 의 테스트 서버 확인을 끝낸다.

스위치 켜기는 `deployments/lcnine/services/infra/services.ts` 의 wallet `HYOSUNG_CASH_RECEIPT_ISSUE_ENABLED` 를 `'true'` 로 바꾸고 wallet 만 다시 배포한다(`--target`). 끄기는 `'false'` 로 되돌려 같은 배포를 한다.
