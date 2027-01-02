import { OutboundTenant } from '@app/tenancy';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';

@Injectable()
export class MembershipServiceClient {
  private readonly logger = new Logger(MembershipServiceClient.name);

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    @Inject(OutboundTenant) private readonly outboundTenant: Pick<OutboundTenant, 'headers'>,
  ) {}

  private getBaseUrl(): string {
    return this.configService.get<string>('MEMBERSHIP_SERVICE_URL') || '';
  }

  private getAuthHeaders(): Record<string, string> {
    const key = this.configService.get<string>('MEMBERSHIP_INTERNAL_KEY');
    return key ? { Authorization: `Bearer ${key}`, ...this.outboundTenant.headers() } : {};
  }

  /**
   * 멤버십 서비스 internal grant 엔드포인트 호출.
   * 이미 활성 구독이 있으면 멤버십 서비스가 no-op으로 처리한다.
   */
  async grantIfNoActiveMembership(userId: string, days: number, memo: string): Promise<{ granted: boolean }> {
    const url = `${this.getBaseUrl()}/internal/grant`;
    try {
      const response = await firstValueFrom(
        this.httpService.post<{ granted: boolean; reason?: string }>(
          url,
          { userId, days, memo },
          { headers: this.getAuthHeaders() },
        ),
      );
      return { granted: response.data?.granted ?? false };
    } catch (error) {
      this.logger.error(`grantIfNoActiveMembership 실패 (userId=${userId}): ${error?.message}`);
      throw error;
    }
  }

  /**
   * 주어진 userId 중 멤버십이 활성(현재 권한 + 미만료)인 userId만 반환.
   * 멤버십 서비스가 SSOT다 — 일일 정합성 크론의 add/remove 판정 기준.
   */
  async getActiveUserIds(userIds: string[]): Promise<string[]> {
    if (!userIds.length) return [];
    const url = `${this.getBaseUrl()}/internal/memberships/active`;
    try {
      const response = await firstValueFrom(
        this.httpService.post<{ activeUserIds: string[] }>(url, { userIds }, { headers: this.getAuthHeaders() }),
      );
      return response.data?.activeUserIds ?? [];
    } catch (error) {
      this.logger.error(`getActiveUserIds 실패: ${error?.message}`);
      throw error;
    }
  }

  /**
   * 활성 멤버십 전체 userId 반환 (후보 목록 없이 전수).
   * cafe24 매핑에 없는 신규 자체가입자까지 포함 — 전체 그룹 정합화 크론의 add 판정 기준.
   */
  async getAllActiveUserIds(): Promise<string[]> {
    const url = `${this.getBaseUrl()}/internal/memberships/active-all`;
    try {
      const response = await firstValueFrom(
        this.httpService.post<{ activeUserIds: string[] }>(url, {}, { headers: this.getAuthHeaders() }),
      );
      return response.data?.activeUserIds ?? [];
    } catch (error) {
      this.logger.error(`getAllActiveUserIds 실패: ${error?.message}`);
      throw error;
    }
  }

  /**
   * 이용권이 아직 닫히지 않은 회원 — 정지 중이거나 결제 결과를 기다리는 회원도 들어간다.
   * 그룹에서 «뺄» 사람을 고르는 기준이라, 목록이 없는 응답을 빈 목록(= 전원 끝남)으로 바꾸지 않고 던진다.
   */
  async getCurrentHolderUserIds(userIds?: string[]): Promise<string[]> {
    const url = `${this.getBaseUrl()}/internal/memberships/current-holders`;
    try {
      const response = await firstValueFrom(
        this.httpService.post<{ userIds?: string[] } | undefined>(url, userIds ? { userIds } : {}, {
          headers: this.getAuthHeaders(),
        }),
      );
      const holders = response.data?.userIds;
      if (!Array.isArray(holders)) throw new Error('응답에 userIds 가 없다');
      return holders;
    } catch (error) {
      this.logger.error(`getCurrentHolderUserIds 실패: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }
}
