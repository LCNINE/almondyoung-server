'use client';

import { useState } from 'react';
import { ProductThumbnailCell } from '@/components/table/table-cells/product-thumbnail-cell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useDebounced } from '@/hooks/use-debounced';
import { useMastersSummary } from '@/lib/services/products/queries';
import type { StartDraft } from '../lib/use-start-draft';
import { EditorCard } from './editor-card';
import { ListProblem } from './list-problem';

const SHOWN = 20;

function MasterResults({ q, start }: { q: string; start: StartDraft }) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const { data, isError, isFetching, refetch } = useMastersSummary({
    q: q || undefined,
    mode: 'all',
    limit: SHOWN,
    page: 1,
  });
  const isBusy =
    start.creating.status === 'running' ||
    start.isCopying ||
    start.copying.status === 'done';

  if (isError) {
    return (
      <ListProblem isFetching={isFetching} onRetry={() => void refetch()}>
        상품을 불러오지 못했어요.
      </ListProblem>
    );
  }

  if (!data) {
    return (
      <p role="status" className="text-sm text-gray-500">
        상품을 찾고 있어요.
      </p>
    );
  }

  if (data.data.length === 0) {
    return (
      <p role="status" className="text-sm text-gray-500">
        {q
          ? '맞는 상품이 없어요. 이름을 짧게 써 보세요.'
          : '아직 상품이 없어요.'}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <ul
        aria-label="찾은 상품"
        className="max-h-[416px] divide-y overflow-y-auto rounded-md border"
      >
        {data.data.map(({ masterId, versionId, name, thumbnail, brand }) => (
          <li
            key={masterId}
            className="flex items-center gap-3 px-3 py-2 text-sm"
          >
            <div className="shrink-0">
              <ProductThumbnailCell thumbnail={thumbnail} />
            </div>
            <span className="min-w-0 flex-1 break-words">
              {name}
              {brand && (
                <span className="block text-xs text-gray-500">{brand}</span>
              )}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`${name} 복사하기`}
              disabled={isBusy}
              onClick={() => {
                setPickedId(masterId);
                start.copy({ masterId, versionId });
              }}
            >
              {isBusy && pickedId === masterId && <Spinner size="sm" />}
              복사하기
            </Button>
          </li>
        ))}
      </ul>
      {data.total > data.data.length && (
        <p className="text-xs text-gray-500">
          {data.total.toLocaleString('ko-KR')}개 중 {data.data.length}개만
          보여요. 이름을 더 써 주세요.
        </p>
      )}
    </div>
  );
}

export function StartCopy({
  start,
  onBack,
}: {
  start: StartDraft;
  onBack: () => void;
}) {
  const [text, setText] = useState('');
  const q = useDebounced(text, 300).trim();
  const { error } = start.copying;

  return (
    <EditorCard title="비슷한 상품 복사하기">
      <p className="-mt-3 text-sm text-gray-500">
        재고 연결은 복사하지 않아요. 복사한 다음 다시 연결해 주세요.
      </p>
      <Input
        autoFocus
        aria-label="상품 이름으로 찾기"
        placeholder="상품 이름으로 찾기"
        autoComplete="off"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <MasterResults q={q} start={start} />
      <Button
        type="button"
        variant="outline"
        className="self-start"
        disabled={start.isCopying}
        onClick={onBack}
      >
        뒤로
      </Button>
    </EditorCard>
  );
}
