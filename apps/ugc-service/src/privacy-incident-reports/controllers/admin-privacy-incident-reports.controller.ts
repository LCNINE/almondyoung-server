import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PiiExport, PiiResponse, RequirePermission } from '@app/authorization';
import {
  AdminPrivacyIncidentReportDetailDto,
  AdminPrivacyIncidentReportExportRowDto,
  AdminPrivacyIncidentReportImageLinkDto,
  AdminPrivacyIncidentReportListResponseDto,
} from '../dto/admin-privacy-incident-report.dto';
import { AdminPrivacyIncidentReportQueryDto } from '../dto/admin-privacy-incident-report-query.dto';
import { PrivacyIncidentReportsService } from '../privacy-incident-reports.service';

// 이 권한은 이 제보를 보라고 주는 것이다 — 번호가 가려지면 대행사 명단과 대조할 수 없어서, 원문도 이 권한 하나로 연다.
const RAW_WITH = ['cs.privacy_report.read'] as const;

@ApiTags('Privacy Incident Reports (admin)')
@ApiBearerAuth()
@Controller('privacy-incident-reports/admin')
export class AdminPrivacyIncidentReportsController {
  constructor(private readonly service: PrivacyIncidentReportsService) {}

  @PiiResponse({
    fields: { 'data[].name': 'name', 'data[].phoneNumber': 'phone' },
    subjects: [{ path: 'data[].id', type: 'privacy_incident_report' }],
    rawWith: RAW_WITH,
  })
  @RequirePermission('cs.privacy_report.read')
  @Get()
  @ApiOperation({ summary: '유출 피해제보 목록 (접수 최신순)' })
  @ApiResponse({ status: 200, type: AdminPrivacyIncidentReportListResponseDto })
  list(@Query() query: AdminPrivacyIncidentReportQueryDto): Promise<AdminPrivacyIncidentReportListResponseDto> {
    return this.service.listForAdmin(query);
  }

  // `:id` 보다 먼저 선언한다 — 뒤에 두면 'export' 가 id 로 읽힌다.
  @PiiResponse({
    fields: { 'rows[].name': 'name', 'rows[].phoneNumber': 'phone', 'rows[].damageDescription': 'text' },
    subjects: [{ path: 'rows[].id', type: 'privacy_incident_report' }],
    rawWith: RAW_WITH,
  })
  @PiiExport()
  @RequirePermission('cs.privacy_report.read')
  @Get('export')
  @ApiOperation({ summary: '유출 피해제보 내보내기 — 전체 행 (사유 헤더 필요)' })
  @ApiResponse({ status: 200, type: [AdminPrivacyIncidentReportExportRowDto] })
  export(): Promise<{ rows: AdminPrivacyIncidentReportExportRowDto[] }> {
    return this.service.exportForAdmin();
  }

  @PiiResponse({
    fields: { name: 'name', phoneNumber: 'phone', damageDescription: 'text' },
    subjects: [{ param: 'id', type: 'privacy_incident_report' }],
    rawWith: RAW_WITH,
  })
  @RequirePermission('cs.privacy_report.read')
  @Get(':id')
  @ApiOperation({ summary: '유출 피해제보 상세 + 같은 번호의 다른 제보' })
  @ApiResponse({ status: 200, type: AdminPrivacyIncidentReportDetailDto })
  get(@Param('id', ParseUUIDPipe) id: string): Promise<AdminPrivacyIncidentReportDetailDto> {
    return this.service.getForAdmin(id);
  }

  // 캡처에는 이름과 가려진 계좌번호가 찍혀 있다 — 링크를 내줄 때마다 접속기록이 남게 개인정보 응답으로 선언한다.
  @PiiResponse({
    fields: { url: 'secret' },
    subjects: [{ param: 'id', type: 'privacy_incident_report' }],
    rawWith: RAW_WITH,
  })
  @RequirePermission('cs.privacy_report.read')
  @Get(':id/images/:fileId/url')
  @ApiOperation({ summary: '제보 캡처 열람 링크 (5분) — 그 제보에 딸린 캡처만' })
  @ApiResponse({ status: 200, type: AdminPrivacyIncidentReportImageLinkDto })
  imageLink(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ): Promise<AdminPrivacyIncidentReportImageLinkDto> {
    return this.service.imageLinkForAdmin(id, fileId);
  }
}
