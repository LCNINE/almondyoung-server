'use client';

import { usePrivacyIncidentReportImageLink } from '@/lib/services/privacy-incident-reports';

/**
 * 제보 캡처 한 장. 비공개 파일이라 공개 주소를 조립하지 않고, 서버가 권한을 확인해 내주는 5분짜리 링크로 그린다.
 * 누르면 새 탭에서 크게 본다.
 */
export function CaptureImage({ reportId, fileId, index }: { reportId: string; fileId: string; index: number }) {
  const { data, isLoading, isError, refetch } = usePrivacyIncidentReportImageLink(reportId, fileId);

  if (isLoading) return <div className="bg-muted h-80 w-56 animate-pulse rounded-md" />;
  if (isError || !data) {
    return (
      <div className="text-muted-foreground flex h-80 w-56 items-center justify-center rounded-md border text-xs">
        캡처를 불러오지 못했습니다.
      </div>
    );
  }

  return (
    <a href={data.url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-md border">
      {/* 서명된 임시 주소라 next/image 최적화(캐시)를 거치지 않는다 */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={data.url}
        alt={`안내 문자 캡처 ${index + 1}`}
        className="h-80 w-auto object-contain"
        // 링크가 만료된 뒤 다시 그려지면 깨진다 — 새 링크를 받는다
        onError={() => void refetch()}
      />
    </a>
  );
}
