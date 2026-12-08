# 구독 자동이체 현금영수증 받기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 자동이체(CMS)를 등록하거나 바꿀 때 고객이 현금영수증 받기를 고르면, 효성 회원 정보에 `receiptFlag`/`receiptNumber` 가 실려 매달 출금분에 현금영수증이 자동 발급된다.

**Architecture:** wallet-web 확인 단계(`cms-account-fields.tsx`)에 스위치를 두고, 폼이 `cashReceiptNumber` 한 칸을 multipart 로 보낸다. wallet 서버는 그 값을 효성 회원 등록(POST)·수정(PUT) 요청의 `receiptFlag`·`receiptNumber` 로 옮긴다. 효성 온라인창구에서 현금영수증 부가서비스는 이미 사용·수수료 0원이다.

**Tech Stack:** NestJS + class-validator (wallet), Next.js client component (wallet-web), jest.

**Spec:** 시안 https://claude.ai/artifact/TzuAfBZmJzFJTEB14vrDxF 의 Main·Business 아트보드

## Global Constraints

- 기본값은 받기(켜짐). 개인 명의는 확인 단계의 휴대폰 번호, 사업자 명의는 앞 단계 사업자등록번호가 기본 번호다.
- 다른 번호로 받기: 휴대폰(`01[016789]` + 7~8자리) 또는 사업자등록번호 10자리(검증 숫자 포함)만 받는다. 인증문자 없음.
- `cashReceiptNumber` 의미: 값 있음 = 받기, `''` = 안 받기, 키 없음 = 등록 땐 안 받기·수정 땐 건드리지 않음(옛 클라이언트 호환).
- 마이페이지·기존 회원 일괄 적용은 범위 밖.
- 화면 문구: "현금영수증 받기", "위 번호로 매달 소득공제용으로 발급돼요.", "사업자등록번호 {번호} 으로 매달 지출증빙용으로 발급돼요.", "발급하지 않아요.", "다른 번호로 받기".
- 특수 인용부호(«» 「」) 금지, 주석에 이슈 번호 금지.

## Review Focus

- 옛 wallet-web(필드 없음)이 계좌를 바꿀 때 기존 현금영수증 설정을 끄지 않아야 한다 → Task 1 의 `keep` 테스트.
- 사업자 명의인데 사용자가 스위치를 끄면 `''` 이 가서 `receiptFlag: 'N'` 이 되어야 한다 → Task 1·2 테스트.
- 다른 번호 칸에 하이픈을 넣어도 숫자만 보내야 한다 → Task 2 테스트.
- 다른 번호가 틀린 형식이면 등록 버튼이 잠겨야 한다(서버는 정규식으로 한 번 더 막는다) → Task 2 테스트.
- 명의(개인↔사업자)를 바꾸면 기본 번호도 따라 바뀌어야 한다 → Task 2 테스트.

---

### Task 1: wallet 서버가 현금영수증 번호를 효성 회원 정보로 옮긴다

**Files:**
- Create: `apps/wallet/src/cms/cms-receipt-fields.ts`, `apps/wallet/src/cms/cms-receipt-fields.spec.ts`
- Modify: `apps/wallet/src/cms/cms-api.client.ts` (`CreateCmsMemberDto`·`UpdateCmsMemberDto` 에 `receiptFlag?: 'Y' | 'N'`, `receiptNumber?: string`)
- Modify: `apps/wallet/src/cms/cms-member.service.ts` (`CmsBankAccountInput` 에 `cashReceiptNumber?: string`; `registerMember` 는 `'off'`, `updateBankAccount` 는 `'keep'` 으로 펼쳐 넣는다)
- Modify: `apps/wallet/src/cms/cms-registration.service.ts` (`RegisterCmsWithAgreementDto` 에 `cashReceiptNumber?: string`)
- Modify: `apps/wallet/src/billing/dto/index.ts` (`CmsBankAccountDto.cashReceiptNumber`: `@IsOptional() @IsString() @Matches(/^(|01[016789]\d{7,8}|\d{10})$/)`, ApiPropertyOptional 설명 포함)

**Interfaces:**
- Produces: `cmsReceiptFields(cashReceiptNumber: string | undefined, whenMissing: 'off' | 'keep'): { receiptFlag?: 'Y' | 'N'; receiptNumber?: string }`

- [ ] **Step 1: 실패하는 테스트** — `cms-receipt-fields.spec.ts`
  - `cmsReceiptFields('01012345678', 'off')` → `{ receiptFlag: 'Y', receiptNumber: '01012345678' }`
  - `cmsReceiptFields('1234567890', 'keep')` → `{ receiptFlag: 'Y', receiptNumber: '1234567890' }`
  - `cmsReceiptFields('', 'keep')` → `{ receiptFlag: 'N' }`
  - `cmsReceiptFields(undefined, 'off')` → `{ receiptFlag: 'N' }`
  - `cmsReceiptFields(undefined, 'keep')` → `{}`
- [ ] **Step 2:** `npx jest apps/wallet/src/cms/cms-receipt-fields.spec.ts --maxWorkers=2` → FAIL(모듈 없음)
- [ ] **Step 3:** 헬퍼 구현, DTO·서비스 배선
- [ ] **Step 4:** 같은 jest + `npx jest apps/wallet/src/cms apps/wallet/src/billing --maxWorkers=2` → PASS, `npm run type-check` → 0
- [ ] **Step 5: Codex 리뷰** (codex:codex-rescue, 읽기 전용) → 지적 판정·반영

### Task 2: 확인 단계 스위치와 폼 전송

**Files:**
- Create: `apps/wallet-web/lib/cms-cash-receipt.ts`, `apps/wallet-web/lib/cms-cash-receipt.spec.ts`
- Modify: `apps/wallet-web/components/cms-account-fields.tsx` (`CmsAccountDetails` 에 `cashReceipt: boolean`, `cashReceiptNumber: string`; `emptyCmsAccountDetails` 는 `true`, `''`; confirm 단계 하단 섹션; `canProceed` 에 형식 검사)
- Modify: `apps/wallet-web/app/pay/[intentId]/billing-setup/billing-setup-form.tsx`, `apps/wallet-web/app/billing-change/billing-change-form.tsx` (`formData.append('cashReceiptNumber', resolveCashReceiptNumber(details))`)

**Interfaces:**
- Consumes: 서버 필드 `cashReceiptNumber` (Task 1)
- Produces:
  - `defaultCashReceiptNumber(d: CmsAccountDetails): string` — personal → `phone`, business → `payerNumber`
  - `resolveCashReceiptNumber(d: CmsAccountDetails): string` — 꺼짐 `''`, 다른 번호가 있으면 숫자만 남긴 그 번호, 없으면 기본 번호
  - `isValidCashReceiptNumber(digits: string): boolean` — 휴대폰 정규식 또는 `isValidBusinessRegistrationNumber`(lib/payer-number)

- [ ] **Step 1: 실패하는 테스트** — `cms-cash-receipt.spec.ts`
  - 개인 명의·켜짐·다른 번호 없음 → `phone`
  - 사업자 명의·켜짐 → `payerNumber`
  - 꺼짐 → `''`
  - 다른 번호 `'010-9876-5432'` → `'01098765432'`
  - `isValidCashReceiptNumber('0101234')` false, `('01012345678')` true, 검증 숫자 틀린 10자리 false
- [ ] **Step 2:** `npx jest apps/wallet-web/lib/cms-cash-receipt.spec.ts --maxWorkers=2` → FAIL
- [ ] **Step 3:** 헬퍼 구현 → 확인 단계 UI(시안대로: 구분선 아래 제목·설명·스위치 `button aria-pressed`, 켜짐이면 "다른 번호로 받기" 링크 → 누르면 입력칸) → 두 폼 전송
- [ ] **Step 4:** jest PASS, `npm run type-check` 0, wallet-web 빌드 모드로 띄워 확인 단계에서 스위치·다른 번호 칸이 시안대로 나오는지 눌러 본다
- [ ] **Step 5: Codex 리뷰** → 반영
