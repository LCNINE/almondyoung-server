import { Injectable, Logger } from '@nestjs/common';
import type { MembershipStatusChangedPayload } from '@packages/event-contracts/streams/membership.stream';
import { MedusaClient } from './medusa.client';
import { EventTrackingService } from '@app/events';
import { MembershipServiceClient } from '../../services/membership-service.client';
import { SlowRetryInboxError } from './slow-retry.error';
import type { SyncResult } from '../../types';

@Injectable()
export class MembershipMedusaSyncService {
  private readonly logger = new Logger(MembershipMedusaSyncService.name);

  constructor(
    private readonly medusaClient: MedusaClient,
    private readonly eventTrackingService: EventTrackingService,
    private readonly membershipServiceClient: MembershipServiceClient,
  ) { }

  /**
   * 그룹 변경 후 카트 가격 재계산. 실패는 전파한다 — 이벤트가 실패로 남아 inbox 가 재시도해야
   * "그룹은 바뀌었는데 가격은 그대로" 인 창이 조용히 닫히지 않는 일이 없다. 재시도 시
   * addCustomerToGroup 은 이미 소속이면 no-op 이라 그룹 쪽 중복 부작용은 없다.
   */
  private async refreshCartPricesAfterGroupChange(customerId: string, userId: string): Promise<void> {
    await this.medusaClient.refreshCustomerCartPrices(customerId);
    this.logger.log(`Cart prices refreshed for customerId=${customerId}, userId=${userId}`);
  }

  /**
   * Handle MembershipStatusChanged event
   *
   * Medusa 고객 그룹(멤버십) 동기화
   */
  async handleMembershipStatusChanged(event: MembershipStatusChangedPayload): Promise<SyncResult> {
    const { userId, email, status } = event;
    const membershipGroupId = process.env.MEDUSA_MEMBERSHIP_GROUP_ID;

    if (!membershipGroupId) {
      this.logger.warn('MEDUSA_MEMBERSHIP_GROUP_ID is not set. Skipping sync.');
      return { success: false, data: { userId, action: 'skipped' } };
    }

    try {
      let customer = await this.medusaClient.findCustomerByAlmondUserId(userId);

      // almond_user_id로 찾은 고객의 이메일이 멤버십 이메일과 다르면 유령 고객
      // (동일 almond_user_id를 가진 비활성/구버전 고객이 먼저 조회될 수 있음)
      let ghostCustomerId: string | null = null;
      let matchedByUserId: typeof customer = null;
      if (customer && email && customer.email !== email) {
        this.logger.warn(
          `almond_user_id(${userId})로 찾은 고객(${customer.id}, email=${customer.email})이 ` +
          `멤버십 이메일(${email})과 불일치 → 유령 고객으로 판단, email fallback 사용`,
        );
        ghostCustomerId = customer.id;
        matchedByUserId = customer;
        customer = null;
      }

      // almond_user_id로 찾지 못한 경우 email fallback (email이 있을 때만)
      if (!customer && email) {
        this.logger.warn(
          `almond_user_id(${userId})로 올바른 고객 미발견, email(${email})로 fallback 조회`,
        );
        customer = await this.medusaClient.findCustomerByEmail(email);

        if (customer) {
          this.logger.log(
            `email fallback 성공: customerId=${customer.id} (userId=${userId}). metadata 자동 복구 중...`,
          );
          // 자동 복구: 올바른 고객에 almond_user_id 추가
          this.medusaClient
            .updateCustomerMetadata(customer.id, { almond_user_id: userId })
            .catch((e) =>
              this.logger.warn(`almond_user_id metadata 자동 복구 실패: ${e?.message}`),
            );
          // 유령 고객의 almond_user_id 제거 (중복 조회 방지)
          if (ghostCustomerId) {
            this.medusaClient
              .clearCustomerMetadataKey(ghostCustomerId, 'almond_user_id')
              .catch((e) =>
                this.logger.warn(`유령 고객 almond_user_id 제거 실패 (ghostId=${ghostCustomerId}): ${e?.message}`),
              );
          }
        }
      }

      // 유령 판정은 "동일 almond_user_id 를 가진 구버전 고객" 을 걸러내려는 것이고, 그 전제는
      // 올바른 고객이 email 로 따로 존재한다는 것이다. fallback 이 아무도 못 찾았다면 전제가 틀린
      // 것 — 유령이 아니라 단순 이메일 드리프트(cafe24 이관, Medusa 쪽 직접 수정 등)다.
      // almond_user_id 는 정확한 식별자이므로 이 경우 원래 매칭으로 복귀한다. 버리면 정상 회원이
      // 그룹에 영영 못 들어간다.
      if (!customer && matchedByUserId) {
        this.logger.warn(
          `email(${email}) fallback 실패 → almond_user_id 매칭 고객(${matchedByUserId.id}, ` +
          `email=${matchedByUserId.email}) 으로 복귀. 이메일 드리프트로 판단.`,
        );
        customer = matchedByUserId;
      }

      // 탈퇴로 고객이 먼저 지워진 뒤 해지 이벤트가 오면 뺄 그룹도 없다. 재시도해도 고객은 돌아오지 않는다.
      if (!customer && (status === 'CANCELLED' || status === 'EXPIRED')) {
        this.logger.log(`Medusa customer not found for ${status} (userId=${userId}) — nothing to remove`);

        return { success: true, data: { userId, action: 'skipped' } };
      }

      if (!customer) {
        const hint = email ? `email=${email}` : `almond_user_id=${userId}`;
        // 고객 미존재는 대개 "부여가 첫 로그인보다 앞선" 순서 문제 — 첫 로그인 때 생성되므로
        // 장기 재시도로 기다린다.
        this.logger.warn(`Medusa customer not found (${hint}), will retry on slow schedule`);
        throw new SlowRetryInboxError(`Medusa customer not found (userId=${userId})`);
      }

      const addStatuses = new Set(['ACTIVE', 'RESUMED']);
      const removeStatuses = new Set(['CANCELLED', 'EXPIRED']); // PAUSED는 혜택 유지 (RESUMED 시 자동 복구)

      if (addStatuses.has(status)) {
        // 재시도로 밀리거나 리컨실이 되살린 이벤트는 그 뒤의 해지보다 늦게 처리될 수 있다. 그대로 넣으면
        // 끝난 회원이 회원가로 계속 산다 — 매일 도는 정합화는 넣기만 해서 되돌리지 않는다(#481).
        // 조회 실패는 던진다. 넣는 쪽은 재시도하면 되고, 모르는 채로 정할 이유가 없다.
        const activeUserIds = await this.membershipServiceClient.getActiveUserIds([userId]);
        if (!activeUserIds.includes(userId)) {
          this.logger.warn(`멤버십 그룹 추가 취소 — SSOT 기준 자격 없음 (userId=${userId}, status=${status})`);
          await this.eventTrackingService
            .trackEffect({
              resourceType: 'UserMembership',
              resourceId: userId,
              action: 'SKIPPED',
              description: `멤버십 그룹 추가 취소 — SSOT 자격 없음 (userId=${userId}, status=${status})`,
              eventType: 'MembershipStatusChanged',
            })
            .catch((e: Error) => this.logger.warn(`trackEffect 실패: ${e.message}`));
          return { success: true, data: { userId, action: 'skipped' } };
        }

        await this.medusaClient.addCustomerToGroup(customer.id, membershipGroupId);
        await this.refreshCartPricesAfterGroupChange(customer.id, userId);
        // ACTIVE 전환 시 membership_activated 트리거 쿠폰 자동 발급.
        // await해서 실패 시 membership inbox event가 재시도되도록 함.
        if (status === 'ACTIVE') {
          await this.medusaClient.issuePromotionsByTrigger(customer.id, 'membership_activated');
        }
        await this.eventTrackingService
          .trackEffect({
            resourceType: 'MedusaCustomer',
            resourceId: customer.id,
            action: 'SYNCED',
            description: `멤버십 그룹 추가 (userId=${userId}, status=${status})`,
            eventType: 'MembershipStatusChanged',
          })
          .catch((e) => this.logger.warn(`trackEffect 실패: ${e?.message}`));
        return { success: true, data: { userId, action: 'synced' } };
      }

      if (removeStatuses.has(status)) {
        // 이벤트 도착이 늦는 사이 재가입·해지철회로 자격이 되살아났을 수 있다. 그대로 빼면
        // 돈 낸 고객이 할인 없는 장바구니를 본다.
        if (await this.isStillActiveInSsot(userId)) {
          this.logger.warn(`멤버십 그룹 제거 취소 — SSOT 기준 여전히 활성 (userId=${userId}, status=${status})`);
          await this.eventTrackingService
            .trackEffect({
              resourceType: 'UserMembership',
              resourceId: userId,
              action: 'SKIPPED',
              description: `멤버십 그룹 제거 취소 — SSOT 활성 (userId=${userId}, status=${status})`,
              eventType: 'MembershipStatusChanged',
            })
            .catch((e) => this.logger.warn(`trackEffect 실패: ${e?.message}`));
          return { success: true, data: { userId, action: 'skipped' } };
        }

        await this.medusaClient.removeCustomerFromGroup(customer.id, membershipGroupId);
        await this.refreshCartPricesAfterGroupChange(customer.id, userId);
        await this.eventTrackingService
          .trackEffect({
            resourceType: 'MedusaCustomer',
            resourceId: customer.id,
            action: 'SYNCED',
            description: `멤버십 그룹 제거 (userId=${userId}, status=${status})`,
            eventType: 'MembershipStatusChanged',
          })
          .catch((e) => this.logger.warn(`trackEffect 실패: ${e?.message}`));
        return { success: true, data: { userId, action: 'synced' } };
      }

      // RECURRING_CANCELLED 등: 그룹 유지 (noop)
      this.logger.log(`Membership status ${status} is a no-op for group sync (userId=${userId})`);
      await this.eventTrackingService
        .trackEffect({
          resourceType: 'UserMembership',
          resourceId: userId,
          action: 'SKIPPED',
          description: `멤버십 상태 ${status}는 그룹 동기화 대상 아님 (userId=${userId})`,
          eventType: 'MembershipStatusChanged',
        })
        .catch((e) => this.logger.warn(`trackEffect 실패: ${e?.message}`));
      return { success: true, data: { userId, action: 'skipped' } };
    } catch (error) {
      this.logger.error(`Failed to sync membership group for userId=${userId}`, error.stack);
      throw error;
    }
  }

  /**
   * SSOT(멤버십 서비스) 기준 자격 생존 여부.
   *
   * 조회에 실패하면 **제거를 그대로 진행한다**(=이 확인이 없던 동작).
   * 잘못 뺀 건은 02:30 전체 활성회원 정합화가 도로 넣어준다.
   */
  private async isStillActiveInSsot(userId: string): Promise<boolean> {
    try {
      const activeUserIds = await this.membershipServiceClient.getActiveUserIds([userId]);
      return activeUserIds.includes(userId);
    } catch (err) {
      this.logger.warn(
        `SSOT 자격 조회 실패 — 제거를 그대로 진행한다 (userId=${userId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  /**
   * 정합화 전용: SSOT 활성 회원을 Medusa 멤버십 그룹에 소속시킨다(누락 시 추가).
   *
   * handleMembershipStatusChanged 의 ACTIVE 경로를 재사용하지 않는 이유:
   * 그 경로는 issuePromotionsByTrigger('membership_activated') 로 쿠폰을 발급한다.
   * 전체 회원을 매일 도는 정합화에서 그걸 부르면 매일 전원 재발급 사고가 난다.
   * 따라서 여기서는 그룹 소속 보장 + **누락을 실제로 고친 회원에 한해** 카트 가격 재계산만 한다.
   * 이미 소속인 대다수 회원에게는 아무 호출도 나가지 않는다.
   * almond_user_id 로만 조회하므로 metadata 가 옳게 박힌 회원(대다수)을 커버한다 —
   * metadata 드리프트 케이스는 이메일 fallback 이 필요해 실시간 이벤트 경로가 담당한다.
   *
   * @returns 'added' 신규 추가 | 'already' 이미 소속 | 'no_customer' 고객 미발견 | 'skipped' 그룹ID 미설정
   */
  async ensureInMembershipGroup(userId: string): Promise<'added' | 'already' | 'no_customer' | 'skipped'> {
    const membershipGroupId = process.env.MEDUSA_MEMBERSHIP_GROUP_ID;
    if (!membershipGroupId) {
      this.logger.warn('MEDUSA_MEMBERSHIP_GROUP_ID is not set. Skipping reconcile.');
      return 'skipped';
    }

    const customer = await this.medusaClient.findCustomerByAlmondUserId(userId);
    if (!customer) return 'no_customer';

    const outcome = await this.medusaClient.addCustomerToGroup(customer.id, membershipGroupId);
    if (outcome === 'added') {
      // 그룹만 고치고 카트를 두면 "그룹 복구 전에 담은 라인은 비회원가" 가 그대로 남는다(#677).
      // 실패는 삼킨다 — 그룹 보장은 이미 끝났고, 카트는 고객이 카트 페이지를 열면 렌더 백스톱
      // (그룹 소속이 스로틀 키에 들어감)이 다시 고친다.
      await this.medusaClient
        .refreshCustomerCartPrices(customer.id)
        .catch((e) => this.logger.warn(`정합화 후 카트 재계산 실패 (userId=${userId}): ${e?.message}`));
    }
    return outcome;
  }

  /** 멤버십 그룹에 든 고객 전부. 그룹 ID 가 없으면 null. */
  async listMembershipGroupMembers(): Promise<{ customerId: string; userId: string | null }[] | null> {
    const membershipGroupId = process.env.MEDUSA_MEMBERSHIP_GROUP_ID;
    if (!membershipGroupId) {
      this.logger.warn('MEDUSA_MEMBERSHIP_GROUP_ID is not set. Skipping reconcile.');
      return null;
    }
    return this.medusaClient.listCustomersInGroup(membershipGroupId);
  }

  /**
   * 정합화 전용: 이용권이 끝난 회원을 그룹에서 뺀다. 목록을 읽은 뒤 다시 가입했을 수 있어 빼기 직전에 한 번 더 묻는다.
   * 조회 실패는 던진다 — 모르는 채로 빼지 않는다.
   */
  async removeFromMembershipGroupIfEnded(customerId: string, userId: string): Promise<'removed' | 'kept'> {
    const membershipGroupId = process.env.MEDUSA_MEMBERSHIP_GROUP_ID;
    const holders = await this.membershipServiceClient.getCurrentHolderUserIds([userId]);
    if (!membershipGroupId || holders.includes(userId)) return 'kept';

    await this.medusaClient.removeCustomerFromGroup(customerId, membershipGroupId);
    // 실패는 삼킨다 — 이미 그룹에서 빠져 다음 날 다시 집히지 않는다. 고객이 카트를 열면 렌더 백스톱이 고친다.
    await this.medusaClient
      .refreshCustomerCartPrices(customerId)
      .catch((e: Error) => this.logger.warn(`정합화 후 카트 재계산 실패 (userId=${userId}): ${e.message}`));
    await this.eventTrackingService
      .trackEffect({
        resourceType: 'MedusaCustomer',
        resourceId: customerId,
        action: 'SYNCED',
        description: `일일 정합화로 멤버십 그룹 제거 (userId=${userId})`,
        eventType: 'MembershipStatusChanged',
      })
      .catch((e: Error) => this.logger.warn(`trackEffect 실패: ${e.message}`));
    return 'removed';
  }
}
