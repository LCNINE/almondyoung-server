import RouteGuard from '@/components/layout/route-guard';
import { ReportDetail } from '@/features/cs/privacy-incident-reports/components/report-detail';

export default async function PrivacyIncidentReportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <RouteGuard screen="/cs/privacy-incident-reports/[id]">
      <div className="flex w-full max-w-[1000px] flex-col gap-y-2 p-3">
        <ReportDetail reportId={id} />
      </div>
    </RouteGuard>
  );
}
