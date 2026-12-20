'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { kstToday } from '@/features/statistics/as-of';
import { StatisticsShell } from '@/features/statistics/components/shell';
import type { LedgerBin, LedgerZoom } from '@/lib/api/domains/analytics/ledger';
import {
  useLedgerExamples,
  useLedgerRun,
  type LedgerRun,
} from '@/lib/services/analytics/ledger';
import { cn } from '@/lib/utils/ui';
import { Answer } from './components/answer';
import { EvidenceGrid } from './components/evidence-grid';
import { QuestionBar } from './components/question-bar';
import { Reading } from './components/reading';
import { screenMessage, shownRun } from './lib/screen-state';

function ErrorLine({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
    >
      <span className="min-w-0 break-words">{message}</span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        다시
      </Button>
    </div>
  );
}

export default function CustomerLedgerTemplate() {
  const examples = useLedgerExamples();
  const [exampleId, setExampleId] = useState<string | null>(null);
  const [zoom, setZoom] = useState<LedgerZoom>('m');
  const [bin, setBin] = useState<LedgerBin | null>(null);

  const example =
    examples.data?.find((item) => item.id === exampleId) ??
    examples.data?.[0] ??
    null;
  const query = useLedgerRun(example, zoom, bin);

  // 마지막으로 받은 답. 단위·묶음을 바꾸는 동안이나 오류가 났을 때 화면이 비지 않게 들고 있는다.
  const [last, setLast] = useState<LedgerRun | null>(null);
  if (query.data && query.data !== last) setLast(query.data);
  const shown = example ? shownRun(last, query.data ?? null, example.id) : null;

  const failed = examples.isError ? examples : query;
  const message = failed.isError ? screenMessage(failed.error) : null;

  return (
    <StatisticsShell hideFilter hideCompanyRevenue>
      <div className="space-y-4">
        <Card className="border border-gray-200 bg-white py-0 shadow-sm">
          <CardContent className="space-y-5 p-5">
            {example && examples.data ? (
              <>
                <QuestionBar
                  examples={examples.data}
                  selectedId={example.id}
                  onSelect={(id) => {
                    setExampleId(id);
                    setBin(null);
                  }}
                />
                <Reading
                  key={example.id}
                  example={example}
                  today={shown?.result.today ?? kstToday()}
                />
              </>
            ) : (
              examples.isPending && <Skeleton className="h-24 w-full" />
            )}
          </CardContent>
        </Card>

        {message && (
          <ErrorLine message={message} onRetry={() => void failed.refetch()} />
        )}

        {example && shown ? (
          <div
            className={cn(
              'space-y-4 transition-opacity',
              query.isFetching && 'opacity-50'
            )}
            aria-busy={query.isFetching}
          >
            <Card className="border border-gray-200 bg-white py-0 shadow-sm">
              <CardContent className="p-5">
                <Answer
                  spec={example.spec}
                  run={shown}
                  selectedBin={bin}
                  onSelectBin={setBin}
                />
              </CardContent>
            </Card>
            <Card className="border border-gray-200 bg-white py-0 shadow-sm">
              <CardContent className="p-5">
                <EvidenceGrid
                  key={example.id}
                  spec={example.spec}
                  run={shown}
                  zoom={zoom}
                  onZoomChange={setZoom}
                />
              </CardContent>
            </Card>
          </div>
        ) : (
          query.isFetching && (
            <>
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-96 w-full" />
            </>
          )
        )}
      </div>
    </StatisticsShell>
  );
}
