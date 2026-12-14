import { Injectable } from '@nestjs/common';
import { NotFoundError } from '@app/shared';
import { ReportFileClient } from './clients/report-file.client';
import type {
  AdminPrivacyIncidentReportDetailDto,
  AdminPrivacyIncidentReportExportRowDto,
  AdminPrivacyIncidentReportImageLinkDto,
  AdminPrivacyIncidentReportListResponseDto,
} from './dto/admin-privacy-incident-report.dto';
import type { AdminPrivacyIncidentReportQueryDto } from './dto/admin-privacy-incident-report-query.dto';
import { PrivacyIncidentReportsManager } from './privacy-incident-reports.manager';
import { PrivacyIncidentReportsReader } from './privacy-incident-reports.reader';
import type { SubmitReportInput } from './types';

@Injectable()
export class PrivacyIncidentReportsService {
  constructor(
    private readonly manager: PrivacyIncidentReportsManager,
    private readonly reader: PrivacyIncidentReportsReader,
    private readonly files: ReportFileClient,
  ) {}

  /** 접수 여부만 돌려준다 — 저장된 값이나 파일 번호는 내보내지 않는다. */
  async submit(input: SubmitReportInput): Promise<{ received: true }> {
    await this.manager.submit(input);
    return { received: true };
  }

  listForAdmin(query: AdminPrivacyIncidentReportQueryDto): Promise<AdminPrivacyIncidentReportListResponseDto> {
    return this.reader.list(query);
  }

  getForAdmin(id: string): Promise<AdminPrivacyIncidentReportDetailDto> {
    return this.reader.findDetail(id);
  }

  /** 그 제보에 딸린 캡처일 때만 5분짜리 링크를 내준다. */
  async imageLinkForAdmin(reportId: string, fileId: string): Promise<AdminPrivacyIncidentReportImageLinkDto> {
    await this.reader.assertImageOf(reportId, fileId);
    const link = await this.files.downloadUrl(fileId);
    if (!link) throw new NotFoundError('Privacy incident report image not found');
    return link;
  }

  async exportForAdmin(): Promise<{ rows: AdminPrivacyIncidentReportExportRowDto[] }> {
    return { rows: await this.reader.exportRows() };
  }
}
