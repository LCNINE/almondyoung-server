'use client';

import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { ReportTable } from '../components/report-table';

export default function PrivacyIncidentReportListTemplate() {
  return (
    <Container>
      <Header title="유출 피해제보" />
      <ReportTable />
    </Container>
  );
}
