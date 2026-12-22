'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { products } from '@/lib/api/domains';
import { productQueryKeys } from '@/lib/services/products/query-keys';

const TODAY_COPY = {
  others:
    '다른 작업자의 일괄 세션에 속한 임시 버전입니다. 발행·삭제는 그 세션에서 합니다.',
  mine: '일괄 세션에 속한 임시 버전입니다. 발행·삭제는 세션에서 합니다.',
  open: '세션 열기',
};

const EDITOR_COPY = {
  others:
    '다른 사람의 일괄 작업에 들어 있는 상품이에요. 판매 시작과 지우기는 그 작업에서 해요.',
  mine: '일괄 작업에 들어 있는 상품이에요. 판매 시작과 지우기는 그 작업에서 해요.',
  open: '일괄 작업 열기',
};

export function BulkSessionNotice({
  bulkSessionId,
  inEditor = false,
}: {
  bulkSessionId: string;
  inEditor?: boolean;
}) {
  const copy = inEditor ? EDITOR_COPY : TODAY_COPY;
  // 세션 API 는 소유자 스코프라 남의 세션은 404/403 이다. 링크를 무조건 걸어놓고
  // 눌렀을 때 404 로 보내는 것보다, 조회해 보고 없으면 링크를 안 거는 편이 정직하다.
  const session = useQuery({
    queryKey: productQueryKeys.bulkSession(bulkSessionId),
    queryFn: () => products.bulkSession.getProgress(bulkSessionId),
    retry: false,
  });

  if (!session.isSuccess) {
    return (
      <Alert>
        <Lock />
        <AlertTitle>{copy.others}</AlertTitle>
      </Alert>
    );
  }

  return (
    <Alert>
      <Lock />
      <AlertTitle>{copy.mine}</AlertTitle>
      <AlertDescription>
        <Link
          href={`/mall/bulk-sessions/${bulkSessionId}`}
          className="underline"
        >
          {copy.open}
        </Link>
      </AlertDescription>
    </Alert>
  );
}
