import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OutboundTenant } from '@app/tenancy';
import { ServiceUnavailableError, UpstreamUnavailableError } from '@app/shared';

export interface RosterEntry {
  userId: string;
  loginId: string;
  username: string;
  phoneNumber: string | null;
  marketingConsent: boolean;
}

const TIMEOUT_MS = 10_000;

/**
 * user-service 의 정상 회원 명단(탈퇴·휴면 제외). 수신 동의 철회가 다음 조회에 바로 보이도록 캐시하지 않는다.
 * user-service 가 이 앱을 부르지 않게(배포 의존 방향) 명단을 이쪽에서 받아 합친다.
 */
@Injectable()
export class CustomerRosterClient {
  constructor(
    @Inject(ConfigService) private readonly config: Pick<ConfigService, 'get'>,
    @Inject(OutboundTenant) private readonly outboundTenant: Pick<OutboundTenant, 'headers'>,
  ) {}

  async fetchRoster(): Promise<RosterEntry[]> {
    const baseUrl = this.config.get<string>('USER_SERVICE_URL');
    const key = this.config.get<string>('USER_SERVICE_INTERNAL_KEY');
    if (!baseUrl || !key) throw new ServiceUnavailableError('회원 명단 조회가 설정되지 않았습니다');

    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/users/internal/customer-roster`, {
      headers: { authorization: `Bearer ${key}`, ...this.outboundTenant.headers() },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new UpstreamUnavailableError(`회원 명단 조회 실패: ${response.status}`);
    return parseRoster(await response.json());
  }
}

function isRosterEntry(value: unknown): value is RosterEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry: Record<string, unknown> = { ...value };
  return (
    typeof entry.userId === 'string' &&
    typeof entry.loginId === 'string' &&
    typeof entry.username === 'string' &&
    (entry.phoneNumber === null || typeof entry.phoneNumber === 'string') &&
    typeof entry.marketingConsent === 'boolean'
  );
}

/** user-service 는 전역 인터셉터가 응답을 `{ success: true, data }` 로 감싼다. */
function parseRoster(body: unknown): RosterEntry[] {
  const envelope: Record<string, unknown> = typeof body === 'object' && body !== null ? { ...body } : {};
  const data = envelope.data;
  if (envelope.success !== true || !Array.isArray(data) || !data.every(isRosterEntry)) {
    throw new UpstreamUnavailableError('회원 명단 응답 형식이 다릅니다');
  }
  return data;
}
