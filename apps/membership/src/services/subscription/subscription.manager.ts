import { Injectable, HttpStatus } from '@nestjs/common';
import { DbService } from '@app/db';
import { membershipSchema } from '../../shared/schemas/entities/schema';
import * as schema from '../../shared/schemas/entities/schema';
import { eq } from 'drizzle-orm';
import { addDays } from 'date-fns';
import { ContractEventManager } from './contract-event.manager';
import { lockMembershipUser } from './membership-user-lock';
import { EntitlementManager } from '../entitlement/entitlement.manager';
import { MembershipEventPublisher } from '../membership-event.publisher';
import { SubscriptionException } from '../../shared/exceptions/subscription.exceptions';

type Contract = typeof schema.subscriptionContracts.$inferSelect;
type Plan = typeof schema.plan.$inferSelect;
type Tier = typeof schema.tiers.$inferSelect;

/**
 * SubscriptionManager (Implementation Layer)
 *
 * 역할: 구독 변경 로직 + 검증 + DB 접근
 * - 구독 업그레이드
 * - 구독 다운그레이드
 * - 구독 무효화
 */
@Injectable()
export class SubscriptionManager {
  constructor(
    private readonly dbService: DbService<typeof membershipSchema>,
    private readonly contractEventManager: ContractEventManager,
    private readonly entitlementManager: EntitlementManager,
    private readonly membershipEventPublisher: MembershipEventPublisher,
  ) {}

  /**
   * 구독 업그레이드 처리
   */
  async upgradeSubscription(
    userId: string,
    currentContract: Contract,
    currentTierId: string,
    newPlan: Plan,
    newTier: Tier,
    currentTierPriority: number,
  ): Promise<{ newEntitlementId: string; effectiveDate: Date }> {
    // 검증: 티어 우선순위 확인
    if (newTier.priorityLevel <= currentTierPriority) {
      throw new SubscriptionException(
        '새 플랜이 현재 플랜보다 등급이 높지 않습니다.',
        'INVALID_PLAN_CHANGE',
        HttpStatus.BAD_REQUEST,
      );
    }

    return await this.dbService.db.transaction(async (tx) => {
      await lockMembershipUser(tx, userId);
      const now = new Date();
      const newEndsAt = addDays(now, newPlan.durationDays);

      // 1. 업그레이드 이벤트 배치 생성
      const [batch] = await tx
        .insert(schema.eventBatches)
        .values({
          type: 'SUBSCRIPTION_UPGRADED',
          effectiveDate: now.toISOString().split('T')[0],
        })
        .returning();

      // 2. 기존 계약의 플랜을 새 플랜으로 업데이트
      await tx
        .update(schema.subscriptionContracts)
        .set({ planId: newPlan.id })
        .where(eq(schema.subscriptionContracts.id, currentContract.id));

      // 3. PLAN_CHANGED 이벤트 추가
      await this.contractEventManager.addEvent(
        tx,
        currentContract.id,
        'PLAN_CHANGED',
        {
          fromPlanId: currentContract.planId,
          toPlanId: newPlan.id,
          fromTierId: currentTierId,
          toTierId: newTier.id,
        },
        'USER',
        userId,
        batch.id,
        userId,
      );

      // 4. 새 권한 생성 (기존 권한은 자동 종료됨)
      const newEntitlement = await this.entitlementManager.createEntitlement(
        tx,
        userId,
        newTier.id,
        now,
        newEndsAt,
        batch.id,
      );

      return {
        newEntitlementId: newEntitlement.id,
        effectiveDate: now,
      };
    });
  }

  /**
   * 구독 다운그레이드 처리
   */
  async downgradeSubscription(
    userId: string,
    currentContract: Contract,
    newPlan: Plan,
    newTier: Tier,
    currentTierPriority: number,
  ): Promise<{ newEntitlementId: string; effectiveDate: Date }> {
    // 검증: 티어 우선순위 확인
    if (newTier.priorityLevel >= currentTierPriority) {
      throw new SubscriptionException(
        '새 플랜이 현재 플랜보다 등급이 낮지 않습니다.',
        'INVALID_PLAN_CHANGE',
        HttpStatus.BAD_REQUEST,
      );
    }

    return await this.dbService.db.transaction(async (tx) => {
      await lockMembershipUser(tx, userId);
      const now = new Date();
      const newEndsAt = addDays(now, newPlan.durationDays);

      // 1. 다운그레이드 이벤트 배치 생성
      const [batch] = await tx
        .insert(schema.eventBatches)
        .values({
          type: 'SUBSCRIPTION_DOWNGRADED',
          effectiveDate: now.toISOString().split('T')[0],
        })
        .returning();

      // 2. 기존 계약의 플랜을 새 플랜으로 업데이트
      await tx
        .update(schema.subscriptionContracts)
        .set({ planId: newPlan.id })
        .where(eq(schema.subscriptionContracts.id, currentContract.id));

      // 3. PLAN_CHANGED 이벤트 추가
      await this.contractEventManager.addEvent(
        tx,
        currentContract.id,
        'PLAN_CHANGED',
        {
          fromPlanId: currentContract.planId,
          toPlanId: newPlan.id,
          changeType: 'DOWNGRADE',
        },
        'USER',
        userId,
        batch.id,
        userId,
      );

      // 4. 새 권한 생성
      const newEntitlement = await this.entitlementManager.createEntitlement(
        tx,
        userId,
        newTier.id,
        now,
        newEndsAt,
        batch.id,
      );

      return {
        newEntitlementId: newEntitlement.id,
        effectiveDate: now,
      };
    });
  }

  /**
   * 구독 무효화 (취소)
   *
   * `announce` 를 넘기면 해지(CANCELLED)를 같은 트랜잭션의 아웃박스에 남긴다 — Medusa 멤버십 그룹 제거와
   * 해지 안내가 이 이벤트로 나간다. 가입했다고 알린 적 없는 계약을 무를 때(정기결제 설정 실패)는 넘기지 않는다.
   */
  async voidSubscription(
    userId: string,
    contract: Contract,
    reason?: string,
    announce?: { reasonCode: string },
  ): Promise<{ cancelledAt: Date; contractId: string }> {
    return await this.dbService.db.transaction(async (tx) => {
      await lockMembershipUser(tx, userId);
      const now = new Date();

      // 계약 행을 잠그고 상태를 다시 본다. 재배달된 환불이 복구된 임시 이용권을 닫지 않게 한다.
      // no key update 는 이벤트 INSERT 의 FK 검사(key share)와 충돌하지 않아 교착을 피한다.
      const [locked] = await tx
        .select({ status: schema.subscriptionContracts.status, cancelledAt: schema.subscriptionContracts.cancelledAt })
        .from(schema.subscriptionContracts)
        .where(eq(schema.subscriptionContracts.id, contract.id))
        .for('no key update')
        .limit(1);
      if (locked?.status === 'CANCELLED') {
        return { cancelledAt: locked.cancelledAt ?? now, contractId: contract.id };
      }

      // 1. 취소 이벤트 배치 생성
      const [batch] = await tx
        .insert(schema.eventBatches)
        .values({
          type: 'SUBSCRIPTION_CANCELLED',
          effectiveDate: now.toISOString().split('T')[0],
        })
        .returning();

      // 2. 계약 무효화
      await tx
        .update(schema.subscriptionContracts)
        .set({
          isVoided: true,
          voidedAt: now,
          reason,
          status: 'CANCELLED',
          cancelledAt: now,
          autoRenewal: false,
          nextBillingDate: null,
        })
        .where(eq(schema.subscriptionContracts.id, contract.id));

      // 3. 권한 종료
      await this.entitlementManager.terminateActiveEntitlement(tx, userId, batch.id);

      // 4. 이어받기 계약이면 남은 임시 일수를 되돌린다(종료 뒤에 불러야 한다)
      await this.entitlementManager.restoreTakenOverGrant(tx, contract, now);

      if (announce) {
        await this.membershipEventPublisher.saveStatusChanged(
          {
            userId,
            status: 'CANCELLED',
            occurredAt: now.toISOString(),
            contractId: contract.id,
            planId: contract.planId,
            reasonCode: announce.reasonCode,
            reasonText: reason,
          },
          tx,
        );
      }

      return {
        cancelledAt: now,
        contractId: contract.id,
      };
    });
  }
}
