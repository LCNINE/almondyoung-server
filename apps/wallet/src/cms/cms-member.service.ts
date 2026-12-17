import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DbService } from '@app/db';
import { and, eq, inArray } from 'drizzle-orm';
import { WalletSchema, billingMethods, cmsAgreements, cmsMembers } from '../schema';
import { CMS_AGREEMENT_REGISTERED_STATUSES } from './cms-agreement-status';
import { BillingMethod, CmsMember } from '../types';
import { CmsApiClient } from './cms-api.client';
import { BillingMethodService } from '../billing/billing-method.service';
import { CmsOperationError, CMS_CUSTOMER_MESSAGES } from './cms-errors';
import { cashReceiptNumberUpdate } from './cms-receipt-fields';

type CmsBankAccountInput = {
  paymentCompany: string;
  payerName: string;
  payerNumber: string;
  paymentNumber: string;
  phone: string;
  /** 현금영수증 받을 번호. 우리 DB 에만 둔다. 빈 값은 지우기, 없으면 등록은 비움·수정은 그대로 */
  cashReceiptNumber?: string;
};

@Injectable()
export class CmsMemberService {
  private readonly logger = new Logger(CmsMemberService.name);

  constructor(
    private readonly dbService: DbService<WalletSchema>,
    private readonly cmsApi: CmsApiClient,
    private readonly billingMethodService: BillingMethodService,
  ) {}

  /**
   * 효성 회원 등록 + billing_methods 레코드 생성.
   * 회원등록은 비동기(D+1 결과 확인)이므로 PENDING 상태로 생성.
   */
  async registerMember(
    userId: string,
    dto: CmsBankAccountInput,
  ): Promise<{ cmsMember: CmsMember; billingMethod: BillingMethod }> {
    // 효성 회원 ID는 고객사가 직접 발급 (20자 이내, A-F0-9)
    const memberId = randomBytes(10).toString('hex').toUpperCase();

    const result = await this.cmsApi.createMember({
      memberId,
      memberName: dto.payerName,
      phone: dto.phone,
      paymentKind: 'CMS',
      paymentCompany: dto.paymentCompany,
      paymentNumber: dto.paymentNumber,
      payerName: dto.payerName,
      payerNumber: dto.payerNumber,
      receiptFlag: 'N',
    });

    if (!result.ok) {
      if (result.error.code === 'CMS_PROVIDER_AUTH_FAILED') {
        throw new CmsOperationError(
          'CMS_PROVIDER_AUTH_FAILED',
          CMS_CUSTOMER_MESSAGES.providerIssue,
          502,
          result.error.message,
        );
      }
      if (result.statusCode >= 500) {
        throw new CmsOperationError(
          'CMS_PROVIDER_UNAVAILABLE',
          CMS_CUSTOMER_MESSAGES.providerIssue,
          502,
          result.error.message,
        );
      }
      throw new CmsOperationError(
        'CMS_MEMBER_REGISTRATION_REJECTED',
        `${CMS_CUSTOMER_MESSAGES.inputRejected} ${result.error.message}`,
        400,
        result.error.message,
      );
    }

    const cmsMemberId = result.data.member.memberId;
    if (!cmsMemberId) {
      throw new Error('CMS API returned no memberId');
    }

    const displayName = `${dto.paymentCompany} ${dto.payerName}`;
    const billingMethod = await this.billingMethodService.registerCmsBillingMethod(userId, cmsMemberId, displayName);

    const rows = await this.dbService.db
      .insert(cmsMembers)
      .values({
        billingMethodId: billingMethod.id,
        userId,
        cmsMemberId,
        paymentCompany: dto.paymentCompany,
        payerName: dto.payerName,
        payerNumber: dto.payerNumber,
        status: 'PENDING',
        cashReceiptNumber: dto.cashReceiptNumber || null,
      })
      .returning();

    return { cmsMember: rows[0], billingMethod };
  }

  async findByCmsMemberId(cmsMemberId: string): Promise<CmsMember | undefined> {
    const rows = await this.dbService.db
      .select()
      .from(cmsMembers)
      .where(eq(cmsMembers.cmsMemberId, cmsMemberId))
      .limit(1);
    return rows[0];
  }

  async findByBillingMethodId(billingMethodId: string): Promise<CmsMember | undefined> {
    const rows = await this.dbService.db
      .select()
      .from(cmsMembers)
      .where(eq(cmsMembers.billingMethodId, billingMethodId))
      .limit(1);
    return rows[0];
  }

  async findByUserId(userId: string): Promise<CmsMember[]> {
    return this.dbService.db.select().from(cmsMembers).where(eq(cmsMembers.userId, userId));
  }

  async findPendingMembers(): Promise<CmsMember[]> {
    return this.dbService.db.select().from(cmsMembers).where(eq(cmsMembers.status, 'PENDING'));
  }

  /**
   * 심사 결과를 반영한다.
   *
   * 🔴 **`PENDING` 인 행만 종결한다** (#707). 폴러가 두 인스턴스에서 겹치면(배포 창) 둘 다 같은
   * PENDING 행을 읽고 둘 다 여기로 들어온다. 무조건 UPDATE 였을 때는 둘 다 성립해 그 뒤의
   * 거절 통지가 두 번 발행됐다. 반환값이 `false` 면 다른 실행이 이미 종결한 것이므로 호출자는
   * 후속 처리(통지·인보이스 종결)를 건너뛴다.
   */
  async updateStatus(
    id: string,
    status: 'REGISTERED' | 'FAILED' | 'DELETED',
    resultCode?: string,
    resultMessage?: string,
  ): Promise<boolean> {
    const claimed = await this.dbService.db
      .update(cmsMembers)
      .set({
        status,
        resultCode: resultCode ?? null,
        resultMessage: resultMessage ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(cmsMembers.id, id), eq(cmsMembers.status, 'PENDING')))
      .returning({ id: cmsMembers.id });

    return claimed.length > 0;
  }

  async updateBankAccount(billingMethodId: string, userId: string, dto: CmsBankAccountInput): Promise<CmsMember> {
    const cmsMember = await this.findByBillingMethodId(billingMethodId);
    if (!cmsMember || cmsMember.userId !== userId) {
      throw new Error('CMS billing method not found or access denied');
    }

    const result = await this.cmsApi.updateMember(cmsMember.cmsMemberId, {
      paymentKind: 'CMS',
      paymentCompany: dto.paymentCompany,
      paymentNumber: dto.paymentNumber,
      payerName: dto.payerName,
      payerNumber: dto.payerNumber,
      phone: dto.phone,
      receiptFlag: 'N',
    });

    if (!result.ok) {
      if (result.error.code === 'CMS_PROVIDER_AUTH_FAILED') {
        throw new CmsOperationError(
          'CMS_PROVIDER_AUTH_FAILED',
          CMS_CUSTOMER_MESSAGES.providerIssue,
          502,
          result.error.message,
        );
      }
      if (result.statusCode >= 500) {
        throw new CmsOperationError(
          'CMS_PROVIDER_UNAVAILABLE',
          CMS_CUSTOMER_MESSAGES.providerIssue,
          502,
          result.error.message,
        );
      }
      throw new CmsOperationError(
        'CMS_MEMBER_UPDATE_REJECTED',
        `${CMS_CUSTOMER_MESSAGES.inputRejected} ${result.error.message}`,
        400,
        result.error.message,
      );
    }

    // 계좌 변경 시 기존 동의자료('등록' 상태)를 무효화한다.
    // 계좌번호/예금주/납부자번호가 바뀌므로 과거 동의자료를 재사용해서는 안 된다.
    // PENDING → REGISTERED 전이 후 새 동의자료가 없으면 isSelectableForRecurringBilling=false가 유지된다.
    // 외부 API 성공 후 내부 상태 반영은 원자화 — 부분 성공 방지.
    await this.dbService.db.transaction(async (tx) => {
      await tx
        .update(cmsMembers)
        .set({
          paymentCompany: dto.paymentCompany,
          payerName: dto.payerName,
          payerNumber: dto.payerNumber,
          ...cashReceiptNumberUpdate(dto.cashReceiptNumber),
          status: 'PENDING',
          resultCode: null,
          resultMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(cmsMembers.id, cmsMember.id));
      await tx
        .update(billingMethods)
        .set({ displayName: `${dto.payerName} (${dto.paymentCompany})`, updatedAt: new Date() })
        .where(eq(billingMethods.id, billingMethodId));
      await tx
        .update(cmsAgreements)
        .set({ status: '변경됨', updatedAt: new Date() })
        .where(
          and(
            eq(cmsAgreements.cmsMemberId, cmsMember.cmsMemberId),
            inArray(cmsAgreements.status, [...CMS_AGREEMENT_REGISTERED_STATUSES]),
          ),
        );
    });

    return { ...cmsMember, status: 'PENDING' };
  }

  async deleteMember(cmsMemberId: string): Promise<void> {
    const result = await this.cmsApi.deleteMember(cmsMemberId);
    if (!result.ok) {
      this.logger.error(`CMS member deletion failed: ${result.error.code} ${result.error.message}`);
      throw new Error(`CMS member deletion failed: ${result.error.code} ${result.error.message}`);
    }

    await this.dbService.db
      .update(cmsMembers)
      .set({ status: 'DELETED', updatedAt: new Date() })
      .where(eq(cmsMembers.cmsMemberId, cmsMemberId));
  }
}
