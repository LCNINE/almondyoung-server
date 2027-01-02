import { Module } from '@nestjs/common';
import { ReportFileClient } from './clients/report-file.client';
import { AdminPrivacyIncidentReportsController } from './controllers/admin-privacy-incident-reports.controller';
import { PrivacyIncidentReportsController } from './controllers/privacy-incident-reports.controller';
import { PrivacyIncidentReportsManager } from './privacy-incident-reports.manager';
import { PrivacyIncidentReportsReader } from './privacy-incident-reports.reader';
import { PrivacyIncidentReportsService } from './privacy-incident-reports.service';

@Module({
  controllers: [PrivacyIncidentReportsController, AdminPrivacyIncidentReportsController],
  providers: [
    PrivacyIncidentReportsService,
    PrivacyIncidentReportsManager,
    PrivacyIncidentReportsReader,
    ReportFileClient,
  ],
})
export class PrivacyIncidentReportsModule {}
