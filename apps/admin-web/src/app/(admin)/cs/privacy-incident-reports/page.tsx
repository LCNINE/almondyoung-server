import RouteGuard from '@/components/layout/route-guard';
import PrivacyIncidentReportListTemplate from '@/features/cs/privacy-incident-reports/template';

/** 결제 대행사 유출 안내 문자를 받은 고객이 쇼핑몰에서 낸 제보. */
export default function PrivacyIncidentReportsPage() {
  return (
    <RouteGuard screen="/cs/privacy-incident-reports">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <PrivacyIncidentReportListTemplate />
      </div>
    </RouteGuard>
  );
}
