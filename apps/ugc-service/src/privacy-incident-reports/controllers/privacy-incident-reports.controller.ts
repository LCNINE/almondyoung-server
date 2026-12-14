import { Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { OptionalAuth, User } from '@app/authorization';
import type { FastifyRequest } from 'fastify';
import { SubmitPrivacyIncidentReportResponseDto } from '../dto/submit-privacy-incident-report.dto';
import { PrivacyIncidentReportsService } from '../privacy-incident-reports.service';
import { readReportForm } from '../read-report-form';

@ApiTags('Privacy Incident Reports')
@Controller('privacy-incident-reports')
export class PrivacyIncidentReportsController {
  constructor(private readonly service: PrivacyIncidentReportsService) {}

  // 로그인 없이 받는다 — 안내 문자를 받은 분 중에는 지금 로그인하지 못하는 분이 있다. 로그인했으면 누구인지 남긴다.
  @OptionalAuth()
  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: '개인정보 유출 피해제보 접수 (이름·휴대폰 번호·캡처 1~3장·피해 내용)' })
  @ApiConsumes('multipart/form-data')
  @ApiResponse({ status: 200, type: SubmitPrivacyIncidentReportResponseDto })
  @ApiResponse({ status: 400, description: '입력값·캡처 형식 오류' })
  @ApiResponse({ status: 429, description: '횟수 제한' })
  async submit(
    @Req() request: FastifyRequest,
    @User('userId') userId?: string,
  ): Promise<SubmitPrivacyIncidentReportResponseDto> {
    const form = await readReportForm(request);
    return this.service.submit({ ...form, userId: userId ?? null });
  }
}
