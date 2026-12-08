import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Validate,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsValidCashReceiptNumberConstraint, IsValidPayerNumberConstraint } from '../../cms/payer-number';
import { IsValidCmsBankCodeConstraint, IsValidCmsAccountLengthConstraint } from '../../cms/cms-banks';

// ─── Billing Method DTOs ────────────────────────────────────────────────────

export class IssueTossBillingKeyDto {
  @ApiProperty({ description: 'Toss authKey from client SDK' })
  @IsString()
  @IsNotEmpty()
  authKey: string;

  @ApiProperty({ description: 'Toss customerKey (unique per user)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  customerKey: string;
}

export class IssueNicepayBillingKeyDto {
  @ApiProperty({
    description: 'AES 암호화된 카드정보 (encData). 프론트에서 NicePay SecretKey로 암호화하여 전달',
  })
  @IsString()
  @IsNotEmpty()
  encData: string;

  @ApiProperty({ description: '상점 거래 고유번호 (가맹점 관리 Unique 값)', maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  orderId: string;

  @ApiPropertyOptional({
    description: '암호화 모드. A2=AES-256/CBC, 미입력=AES-128/ECB(기본)',
    enum: ['A2'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['A2'])
  encMode?: string;

  @ApiPropertyOptional({ description: '구매자 이름', maxLength: 30 })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  buyerName?: string;

  @ApiPropertyOptional({ description: '구매자 이메일', maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  buyerEmail?: string;

  @ApiPropertyOptional({ description: '구매자 전화번호 (숫자만)', maxLength: 20 })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  buyerTel?: string;
}

export class RegisterCmsBillingMethodDto {
  @ApiProperty({ description: 'CMS member ID from 효성' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  cmsMemberId: string;

  @ApiProperty({ description: 'Display name (e.g. "국민은행 ****1234")' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  displayName?: string;
}

export class CmsBankAccountDto {
  @ApiProperty({ description: '은행코드 3자리 (예: 004=국민, 088=신한)', example: '004' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{3}$/, { message: 'paymentCompany must be a 3-digit bank code' })
  @Validate(IsValidCmsBankCodeConstraint)
  @MaxLength(3)
  paymentCompany: string;

  @ApiProperty({ description: '예금주명', maxLength: 15 })
  @IsString()
  @IsNotEmpty()
  // 앞뒤 공백·공백만으로 구성된 이름을 차단. 사업자 예금주명은 (주) 등 특수문자를 포함할 수 있어 문자 종류는 제한하지 않는다.
  @Matches(/^\S(?:.*\S)?$/, { message: 'payerName must not have leading or trailing whitespace' })
  @MaxLength(15)
  payerName: string;

  @ApiProperty({ description: '생년월일 6자리(YYMMDD) 또는 사업자번호 10자리', maxLength: 10 })
  @IsString()
  @IsNotEmpty()
  @Matches(/^(\d{6}|\d{10})$/, { message: 'payerNumber must be 6 or 10 digits' })
  @Validate(IsValidPayerNumberConstraint)
  @MaxLength(10)
  payerNumber: string;

  @ApiProperty({ description: '계좌번호 (숫자만, 4~16자리)', maxLength: 16 })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4,16}$/, { message: 'paymentNumber must be 4 to 16 digits' })
  @Validate(IsValidCmsAccountLengthConstraint)
  @MaxLength(16)
  paymentNumber: string;

  @ApiProperty({ description: '연락처 (숫자만)', maxLength: 20 })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{8,20}$/, { message: 'phone must contain 8 to 20 digits' })
  @MaxLength(20)
  phone: string;

  @ApiPropertyOptional({
    description: '현금영수증 받을 번호(휴대폰 또는 사업자등록번호, 숫자만). 빈 값은 안 받기, 없으면 등록은 안 받기·변경은 기존 설정 유지',
    maxLength: 11,
  })
  @ValidateIf((o: CmsBankAccountDto) => o.cashReceiptNumber !== undefined)
  @Validate(IsValidCashReceiptNumberConstraint)
  cashReceiptNumber?: string;
}

/** 계좌 등록 + 동의자료. 멤버십 가입 도중이면 가입 의도를 함께 받아 서버가 가입까지 만든다. */
export class CmsBankAccountWithAgreementDto extends CmsBankAccountDto {
  @ApiPropertyOptional({ description: '가입할 멤버십 플랜 — 있으면 동의자료 접수와 함께 가입을 요청한다' })
  @IsOptional()
  @IsUUID()
  planId?: string;

  @ApiPropertyOptional({ description: '가입 폼이 남긴 약관 동의 id' })
  @IsOptional()
  @IsUUID()
  termsAgreementId?: string;
}

export class CheckCmsAccountDto {
  @ApiProperty({ description: '은행코드 3자리 (예: 004=국민, 088=신한)', example: '004' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{3}$/, { message: 'paymentCompany must be a 3-digit bank code' })
  @Validate(IsValidCmsBankCodeConstraint)
  @MaxLength(3)
  paymentCompany: string;

  @ApiProperty({ description: '계좌번호 (숫자만, 4~16자리)', maxLength: 16 })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4,16}$/, { message: 'paymentNumber must be 4 to 16 digits' })
  @Validate(IsValidCmsAccountLengthConstraint)
  @MaxLength(16)
  paymentNumber: string;

  @ApiProperty({ description: '생년월일 6자리(YYMMDD) 또는 사업자번호 10자리', maxLength: 10 })
  @IsString()
  @IsNotEmpty()
  @Matches(/^(\d{6}|\d{10})$/, { message: 'payerNumber must be 6 or 10 digits' })
  @Validate(IsValidPayerNumberConstraint)
  @MaxLength(10)
  payerNumber: string;
}

export class CheckCmsAccountResponseDto {
  @ApiProperty({ description: '계좌·실명번호가 은행에서 확인되었는지' })
  verified: boolean;

  @ApiPropertyOptional({ description: '확인된 예금주명. 조회 실패 시 null', nullable: true })
  payerName: string | null;

  @ApiPropertyOptional({
    description:
      'MISMATCH=정보 불일치(틀린 칸 정정), UNAVAILABLE=실시간 확인 불가(재시도 안내). 둘 다 등록은 진행하지 않는다',
    enum: ['MISMATCH', 'UNAVAILABLE'],
    nullable: true,
  })
  reason: 'MISMATCH' | 'UNAVAILABLE' | null;

  @ApiPropertyOptional({ description: '고객에게 보여줄 안내 문구', nullable: true })
  message: string | null;

  @ApiPropertyOptional({
    description: '효성이 준 원본 결과 코드 (1001=계좌번호오류, 2001=생년월일/사업자번호 불일치). CS 진단용',
    nullable: true,
  })
  providerCode: string | null;
}

export class BillingMethodResponseDto {
  @ApiProperty()
  id: string;

  @ApiPropertyOptional({
    description: 'CMS 수단의 심사 상태 (PENDING=심사 중, REGISTERED=사용 가능). 비 CMS 수단은 null.',
  })
  cmsMemberStatus?: string | null;

  @ApiProperty()
  userId: string;

  @ApiProperty()
  providerType: string;

  @ApiProperty()
  displayName: string | null;

  @ApiProperty()
  method: Record<string, unknown> | null;

  @ApiProperty()
  status: string;

  @ApiProperty()
  expiresAt: Date | null;

  @ApiProperty()
  createdAt: Date;
}

export class RegisterCmsWithAgreementResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  userId: string;

  @ApiProperty()
  providerType: string;

  @ApiProperty()
  displayName: string | null;

  @ApiProperty()
  status: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ description: 'CMS 회원 ID (효성)' })
  cmsMemberId: string;

  @ApiProperty({ description: '심사 상태 (PENDING · REGISTERED · FAILED)' })
  cmsMemberStatus: string;

  @ApiProperty({ description: '동의자료 상태 (등록 · 실패 · null)' })
  agreementStatus: string | null;

  @ApiProperty({ description: '동의자료 업로드 실패 여부. true이면 관리자 처리 필요' })
  agreementUploadFailed: boolean;
}

export class CmsBillingMethodStatusDto {
  @ApiProperty({ description: 'billing_methods.id' })
  billingMethodId: string;

  @ApiProperty()
  userId: string;

  @ApiProperty()
  providerType: string;

  @ApiProperty()
  displayName: string | null;

  @ApiProperty({ enum: ['ACTIVE', 'REVOKED', 'DELETED', 'EXPIRED'] })
  billingMethodStatus: string;

  @ApiProperty({ description: '효성 CMS 회원 ID', nullable: true })
  cmsMemberId: string | null;

  @ApiProperty({ enum: ['PENDING', 'REGISTERED', 'FAILED', 'DELETED'] })
  cmsMemberStatus: string;

  @ApiProperty({ description: '동의자료 최신 상태 (등록·실패·null)', nullable: true })
  agreementStatus: string | null;

  @ApiProperty({ description: 'true이면 정기결제 수단으로 선택 가능 (REGISTERED + 동의자료 등록 + ACTIVE)' })
  isSelectableForRecurringBilling: boolean;

  @ApiProperty({ description: '고객 표시용 상태 레이블' })
  statusLabel: string;

  @ApiProperty({ nullable: true })
  resultCode: string | null;

  @ApiProperty({ nullable: true })
  resultMessage: string | null;

  @ApiProperty({ nullable: true })
  paymentCompany: string | null;

  @ApiProperty({ nullable: true })
  payerName: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

// ─── Billing Agreement DTOs ─────────────────────────────────────────────────

export class CreateBillingAgreementDto {
  @ApiProperty({ description: 'User ID' })
  @IsUUID()
  userId: string;

  @ApiProperty({ description: 'Subscriber reference (e.g. contractId)' })
  @IsString()
  @IsNotEmpty()
  subscriberRef: string;

  @ApiProperty({ description: 'Subscriber type (e.g. MEMBERSHIP)' })
  @IsString()
  @IsNotEmpty()
  subscriberType: string;

  @ApiPropertyOptional({ description: 'Specific billing method ID. If omitted, uses the latest active method.' })
  @IsOptional()
  @IsUUID()
  billingMethodId?: string;

  @ApiPropertyOptional({
    description:
      'ADR-0027 선적용: CMS 계좌가 심사 중(PENDING)이어도 agreement 생성을 허용. 인보이스 기반 정기결제 경로 전용 — 심사 대기는 wallet 인보이스(MANDATE_PENDING)가 흡수한다.',
  })
  @IsOptional()
  @IsBoolean()
  allowPendingMandate?: boolean;
}

export class DirectBillingChargeDto {
  @ApiProperty({ description: 'User ID' })
  @IsUUID()
  userId: string;

  @ApiProperty({ description: 'Billing method ID to charge' })
  @IsUUID()
  billingMethodId: string;

  @ApiProperty({ description: 'Amount to charge' })
  @IsNotEmpty()
  amount: number;

  @ApiPropertyOptional({ description: 'Currency (default: KRW)' })
  @IsOptional()
  @IsString()
  currency?: string;

  @ApiPropertyOptional({ description: 'Purpose (default: SUBSCRIPTION)' })
  @IsOptional()
  @IsString()
  purpose?: string;

  @ApiPropertyOptional({ description: 'Metadata' })
  @IsOptional()
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Idempotency key' })
  @IsOptional()
  @IsString()
  idempotencyKey?: string;
}

export class UpdateBillingMethodDto {
  @ApiProperty({ description: 'New billing method ID' })
  @IsUUID()
  billingMethodId: string;
}

export class BillingAgreementResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  userId: string;

  @ApiProperty()
  billingMethodId: string;

  @ApiProperty()
  subscriberRef: string;

  @ApiProperty()
  subscriberType: string;

  @ApiProperty()
  status: string;

  @ApiProperty()
  createdAt: Date;
}
