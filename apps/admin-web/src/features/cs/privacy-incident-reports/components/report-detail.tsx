'use client';

import Link from 'next/link';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { Spinner } from '@/components/ui/spinner';
import { usePrivacyIncidentReport } from '@/lib/services/privacy-incident-reports';
import { displayReportPhone, formatReportTime } from '../lib/report-csv';
import { CaptureImage } from './capture-image';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-4 border-b px-6 py-3 text-sm last:border-b-0">
      <dt className="text-muted-foreground w-28 shrink-0">{label}</dt>
      <dd className="min-w-0 flex-1 whitespace-pre-wrap break-words">{children}</dd>
    </div>
  );
}

export function ReportDetail({ reportId }: { reportId: string }) {
  const { data, isLoading, isError } = usePrivacyIncidentReport(reportId);

  if (isLoading) {
    return (
      <Container>
        <div className="flex h-40 items-center justify-center">
          <Spinner />
        </div>
      </Container>
    );
  }
  if (isError || !data) {
    return (
      <Container>
        <p className="text-muted-foreground px-6 py-10 text-center text-sm">제보를 불러오지 못했습니다.</p>
      </Container>
    );
  }

  return (
    <div className="flex flex-col gap-y-3">
      <Container>
        <Header title="유출 피해제보" />
        <dl>
          <Row label="접수 시각">{formatReportTime(data.createdAt)}</Row>
          <Row label="이름">{data.name}</Row>
          <Row label="휴대폰 번호">{displayReportPhone(data.phoneNumber)}</Row>
          <Row label="회원">
            {data.userId ? (
              <Link href={`/customer-window/${data.userId}`} target="_blank" className="underline">
                로그인한 채 제보
              </Link>
            ) : (
              '로그인 없이 제보'
            )}
          </Row>
          <Row label="피해 내용">{data.damageDescription ?? '-'}</Row>
        </dl>
      </Container>

      <Container>
        <Header title={`안내 문자 캡처 ${data.images.length}장`} />
        <div className="flex flex-wrap gap-3 px-6 py-4">
          {data.images.map((image, index) => (
            <CaptureImage key={image.fileId} reportId={data.id} fileId={image.fileId} index={index} />
          ))}
        </div>
      </Container>

      {data.samePhoneReports.length > 0 && (
        <Container>
          <Header title="같은 번호의 다른 제보" />
          <ul className="px-6 py-3 text-sm">
            {data.samePhoneReports.map((other) => (
              <li key={other.id} className="py-1">
                <Link href={`/cs/privacy-incident-reports/${other.id}`} className="underline">
                  {formatReportTime(other.createdAt)}
                </Link>
                {other.hasDamage && <span className="ml-2 text-red-600">피해 내용 있음</span>}
              </li>
            ))}
          </ul>
        </Container>
      )}
    </div>
  );
}
