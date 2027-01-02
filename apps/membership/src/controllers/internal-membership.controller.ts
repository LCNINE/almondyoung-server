import { BadRequestException, Controller, Post, Body, HttpCode, HttpStatus, Logger } from '@nestjs/common';
import { MembershipInternalAuth } from '../shared/decorators/internal-auth.decorator';
import { AdminOperationsService } from '../services/admin-operations.service';
import { EntitlementService } from '../services/entitlement.service';
import { ArrearsReader } from '../services/arrears/arrears.reader';
import { ActiveEntitlementExistsError } from '../services/entitlement/active-entitlement-exists.error';

@Controller('internal')
@MembershipInternalAuth()
export class InternalMembershipController {
  private readonly logger = new Logger(InternalMembershipController.name);

  constructor(
    private readonly adminOperationsService: AdminOperationsService,
    private readonly entitlementService: EntitlementService,
    private readonly arrearsReader: ArrearsReader,
  ) {}

  /**
   * 시스템 내부 전용 구독 지급 엔드포인트 (channel-adapter → membership 서비스 간 호출)
   * 이미 활성 구독이 있으면 no-op으로 처리한다.
   */
  @Post('grant')
  @HttpCode(HttpStatus.OK)
  async internalGrant(@Body() body: { userId: string; days: number; memo?: string }) {
    const { userId, days, memo } = body;
    try {
      await this.adminOperationsService.adminGrantSubscriptionByDays(userId, days, memo ?? null, 'system');
      this.logger.log(`[internal/grant] 구독 지급 완료: userId=${userId}, days=${days}`);
      return { granted: true };
    } catch (error) {
      if (error instanceof ActiveEntitlementExistsError) {
        this.logger.log(`[internal/grant] 이미 활성 구독 존재, skip: userId=${userId}`);
        return { granted: false, reason: 'already_active' };
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`[internal/grant] 실패: userId=${userId}, ${message}`);
      throw error;
    }
  }

  /**
   * 주어진 userId 중 멤버십 활성(현재 권한 + 미만료)인 userId만 반환.
   * channel-adapter 일일 정합성 크론이 메두사 고객 그룹 add/remove 판정에 사용한다.
   */
  @Post('memberships/active')
  @HttpCode(HttpStatus.OK)
  async getActiveMemberships(@Body() body: { userIds: string[] }): Promise<{ activeUserIds: string[] }> {
    const userIds = Array.isArray(body?.userIds) ? body.userIds : [];
    const activeUserIds = await this.entitlementService.getActiveUserIds(userIds);
    return { activeUserIds };
  }

  /**
   * 활성 멤버십 전체 userId 반환 (후보 목록 없이 전수).
   * channel-adapter 전체 정합화 크론이 실시간 그룹동기화 이벤트 유실분을 복구하는 데 쓴다.
   */
  @Post('memberships/active-all')
  @HttpCode(HttpStatus.OK)
  async getAllActiveMemberships(): Promise<{ activeUserIds: string[] }> {
    const activeUserIds = await this.entitlementService.getAllActiveUserIds();
    return { activeUserIds };
  }

  /**
   * 이용권이 아직 닫히지 않은 회원. 정지 중이거나 결제 결과를 기다리느라 종료일만 지난 회원도 들어간다.
   * channel-adapter 가 메두사 고객 그룹에서 뺄 사람을 고를 때 쓴다. userIds 를 생략하면 전수.
   */
  @Post('memberships/current-holders')
  @HttpCode(HttpStatus.OK)
  async getCurrentHolders(@Body() body?: { userIds?: string[] }): Promise<{ userIds: string[] }> {
    const asked = body?.userIds;
    if (asked !== undefined && !Array.isArray(asked)) throw new BadRequestException('userIds must be an array');
    const userIds = await this.entitlementService.getCurrentHolderUserIds(asked);
    return { userIds };
  }

  /**
   * 미납 요금이 남은 계정의 userId 전부. notification 관리자 알림톡의 «미납 회원» 대상이 쓴다.
   * 관리자가 미리보기·발송을 누를 때만 불린다.
   */
  @Post('memberships/arrears-outstanding')
  @HttpCode(HttpStatus.OK)
  async getArrearsOutstandingUsers(): Promise<{ userIds: string[] }> {
    const userIds = await this.arrearsReader.outstandingUserIds();
    return { userIds };
  }
}
