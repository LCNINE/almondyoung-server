'use client';

import { ShellLink } from '@/components/layout/tenant-shell/shell-link';
import { DateCell } from '@/components/table/table-cells/common/date-cell';
import { useMyDrafts } from '@/lib/services/products/queries';
import { buildDraftEditPath } from '../../my-drafts/lib/draft-edit-path';
import { EditorCard } from './editor-card';
import { ListProblem } from './list-problem';

const SHOWN = 5;

function DraftList() {
  const { data, isError, isFetching, refetch } = useMyDrafts(
    { page: 1, limit: SHOWN, sort: 'updatedAt', order: 'desc' },
    { refetchOnMount: 'always' }
  );

  if (isError) {
    return (
      <ListProblem isFetching={isFetching} onRetry={() => void refetch()}>
        쓰던 상품을 불러오지 못했어요.
      </ListProblem>
    );
  }

  if (!data) {
    return (
      <p role="status" className="text-sm text-gray-500">
        쓰던 상품을 불러오고 있어요.
      </p>
    );
  }

  if (data.data.length === 0) {
    return <p className="text-sm text-gray-500">쓰던 상품이 없어요.</p>;
  }

  return (
    <>
      <ul
        aria-label="쓰던 상품"
        className="-mt-2 divide-y rounded-md border text-sm"
      >
        {data.data.map(({ masterId, versionId, name, updatedAt }) => (
          <li key={versionId}>
            <ShellLink
              href={buildDraftEditPath(masterId, versionId)}
              className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-gray-50"
            >
              <span className="min-w-0 break-words">
                {name.trim() || '이름 없는 상품'}
              </span>
              <span className="shrink-0 text-xs text-gray-500">
                <DateCell value={updatedAt} withTime />
              </span>
            </ShellLink>
          </li>
        ))}
      </ul>
      {data.total > data.data.length && (
        <ShellLink
          href="/mall/my-drafts"
          className="self-start text-sm font-medium underline underline-offset-4"
        >
          작성중인 상품 {data.total}개 모두 보기
        </ShellLink>
      )}
    </>
  );
}

export function StartDrafts() {
  return (
    <EditorCard title="쓰던 상품 이어 쓰기">
      <DraftList />
    </EditorCard>
  );
}
