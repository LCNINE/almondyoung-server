import type { PrivacyIncidentReportExportRow } from '@/lib/api/domains/privacy-incident-reports';
import { buildCsv } from '@/lib/csv/build-csv';
import { formatPhoneNumber, toE164 } from '@/lib/utils/phone';

export const PRIVACY_INCIDENT_REPORT_CSV_HEADER = ['접수시각', '이름', '휴대폰번호', '피해내용', '캡처수'] as const;

const KST = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** 한국 시각 `YYYY-MM-DD HH:mm`. */
export function formatReportTime(iso: string): string {
  return KST.format(new Date(iso));
}

/** 저장된 번호(숫자만)를 `010-1234-5678` 꼴로. 서버가 가린 번호는 그대로 둔다. */
export function displayReportPhone(phoneNumber: string): string {
  if (phoneNumber.includes('*')) return phoneNumber;
  return formatPhoneNumber(toE164(phoneNumber)) || phoneNumber;
}

/** 번호는 하이픈을 넣는다 — 숫자만 두면 엑셀이 앞자리 0 을 지운다. */
export function privacyIncidentReportCsv(rows: readonly PrivacyIncidentReportExportRow[]): string {
  return buildCsv(
    PRIVACY_INCIDENT_REPORT_CSV_HEADER,
    rows.map((row) => [
      formatReportTime(row.createdAt),
      row.name,
      displayReportPhone(row.phoneNumber),
      row.damageDescription,
      row.imageCount,
    ]),
  );
}
