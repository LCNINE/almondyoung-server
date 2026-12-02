import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UpstreamUnavailableError } from '@app/shared';
import { OutboundTenant } from '@app/tenancy';
import { z } from 'zod';

const TIMEOUT_MS = 10_000;

const claimedMaster = z.object({ masterId: z.string().nullable() });

@Injectable()
export class CorePrintCatalogClient {
  private readonly logger = new Logger(CorePrintCatalogClient.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(OutboundTenant) private readonly outboundTenant: Pick<OutboundTenant, 'headers'>,
  ) {}

  // core 연결표에서 이 템플릿으로 게시한 상품. 게시한 적이 없으면 null
  async claimedMaster(templateId: string): Promise<string | null> {
    const baseUrl = this.config.get<string>('CORE_SERVICE_URL');
    const key = this.config.get<string>('CORE_INTERNAL_KEY');
    if (!baseUrl || !key) throw new Error('CORE_SERVICE_URL/CORE_INTERNAL_KEY is not configured');

    const path = `/internal/print-catalog/templates/${encodeURIComponent(templateId)}/master`;
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      headers: { Authorization: `Bearer ${key}`, ...this.outboundTenant.headers() },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((error: unknown) => {
      this.logger.error(`core ${path} 호출 실패: ${String(error)}`);
      throw new UpstreamUnavailableError('게시한 상품을 확인하지 못했습니다.');
    });

    if (!response.ok) {
      this.logger.error(`core ${path} 실패 ${response.status}`);
      throw new UpstreamUnavailableError('게시한 상품을 확인하지 못했습니다.');
    }

    return claimedMaster.parse(await response.json()).masterId;
  }
}
