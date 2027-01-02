import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OutboundTenant } from '@app/tenancy';
import { UpstreamUnavailableError } from '@app/shared';
import { mintServiceToken } from '../../almond-template/clients/service-token';
import {
  IMAGE_LINK_EXPIRES_SEC,
  PRIVACY_INCIDENT_REPORT_FILE_CONTEXT_ID,
  PRIVACY_INCIDENT_REPORT_SERVICE_SUBJECT,
} from '../privacy-incident-reports.constants';
import type { ReportImageMime } from '../report-input';

/**
 * 제보 캡처를 file-service 에 올리고 여는 클라이언트. 제보자는 로그인하지 않았을 수 있어 ugc 의 서비스 토큰으로 부른다 —
 * 파일의 소유자는 이 서비스 주체이고, 직원에게는 ugc 가 권한을 확인한 뒤 짧은 링크만 내준다.
 */
@Injectable()
export class ReportFileClient {
  private readonly logger = new Logger(ReportFileClient.name);
  private readonly baseUrl: string;

  constructor(
    private readonly config: ConfigService,
    @Inject(OutboundTenant) private readonly outboundTenant: Pick<OutboundTenant, 'tenantId'>,
  ) {
    this.baseUrl = (config.get<string>('FILE_SERVICE_URL') ?? 'http://localhost:3010').replace(/\/+$/, '');
  }

  async upload(body: Buffer, fileName: string, contentType: ReportImageMime): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(body)], { type: contentType }), fileName);
    form.append('contextId', PRIVACY_INCIDENT_REPORT_FILE_CONTEXT_ID);
    form.append('isPublic', 'false');
    const response = await fetch(`${this.baseUrl}/files/upload`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: form,
    });
    if (!response.ok) await this.fail(response, '제보 캡처 업로드');
    const data = (await response.json()) as { data?: { id?: string }; id?: string };
    const id = data.data?.id ?? data.id;
    if (!id) throw new UpstreamUnavailableError('제보 캡처 업로드 응답에 id 가 없습니다.');
    return id;
  }

  /** 화면에 그릴 5분짜리 링크. 파일이 없으면 null. */
  async downloadUrl(fileId: string): Promise<{ url: string; expiresAt: string } | null> {
    const response = await fetch(`${this.baseUrl}/files/${fileId}/download?expiresIn=${IMAGE_LINK_EXPIRES_SEC}`, {
      headers: this.authHeaders(),
    });
    if (response.status === 404) return null;
    if (!response.ok) await this.fail(response, '제보 캡처 링크 발급');
    const data = (await response.json()) as {
      data?: { signedUrl?: string; expiresAt?: string };
      signedUrl?: string;
      expiresAt?: string;
    };
    const signed = data.data ?? data;
    if (!signed.signedUrl) throw new UpstreamUnavailableError('제보 캡처 링크 응답에 signedUrl 이 없습니다.');
    return { url: signed.signedUrl, expiresAt: String(signed.expiresAt ?? '') };
  }

  async remove(fileId: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/files/${fileId}`, { method: 'DELETE', headers: this.authHeaders() });
    if (!response.ok && response.status !== 404) await this.fail(response, '제보 캡처 삭제');
  }

  private authHeaders(): Record<string, string> {
    const secret = this.config.get<string>('AUTH_SECRET');
    if (!secret) throw new Error('AUTH_SECRET is not configured');
    const token = mintServiceToken(secret, this.outboundTenant.tenantId(), PRIVACY_INCIDENT_REPORT_SERVICE_SUBJECT);
    return { Authorization: `Bearer ${token}` };
  }

  private async fail(response: Response, action: string): Promise<never> {
    const detail = await response.text().catch(() => '');
    this.logger.error(`${action} 실패 ${response.status}: ${detail.slice(0, 500)}`);
    throw new UpstreamUnavailableError(`${action}에 실패했습니다.`);
  }
}
