import { Injectable } from '@nestjs/common';
import { PrivacyIncidentReportsManager } from './privacy-incident-reports.manager';
import type { SubmitReportInput } from './types';

@Injectable()
export class PrivacyIncidentReportsService {
  constructor(private readonly manager: PrivacyIncidentReportsManager) {}

  /** 접수 여부만 돌려준다 — 저장된 값이나 파일 번호는 내보내지 않는다. */
  async submit(input: SubmitReportInput): Promise<{ received: true }> {
    await this.manager.submit(input);
    return { received: true };
  }
}
