import { Module } from '@nestjs/common';
import { ReportFileClient } from './clients/report-file.client';
import { PrivacyIncidentReportsController } from './controllers/privacy-incident-reports.controller';
import { PrivacyIncidentReportsManager } from './privacy-incident-reports.manager';
import { PrivacyIncidentReportsService } from './privacy-incident-reports.service';

@Module({
  controllers: [PrivacyIncidentReportsController],
  providers: [PrivacyIncidentReportsService, PrivacyIncidentReportsManager, ReportFileClient],
})
export class PrivacyIncidentReportsModule {}
