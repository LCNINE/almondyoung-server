'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { kstToday } from '@/features/statistics/as-of';
import { StatisticsShell } from '@/features/statistics/components/shell';
import type {
  LedgerBin,
  LedgerExample,
  LedgerZoom,
} from '@/lib/api/domains/analytics/ledger';
import {
  useLedgerAsk,
  useLedgerExamples,
  useLedgerRun,
  type LedgerRun,
} from '@/lib/services/analytics/ledger';
import { cn } from '@/lib/utils/ui';
import { Answer } from './components/answer';
import { AskBox } from './components/ask-box';
import { EvidenceGrid } from './components/evidence-grid';
import { QuestionBar } from './components/question-bar';
import { Reading } from './components/reading';
import { askNotice, computeError, shownRun } from './lib/screen-state';

function ErrorLine({
  message,
  onRetry,
}: {
  message: string;
  /** 없으면 [다시] 를 보이지 않는다. */
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700"
    >
      <span className="min-w-0 break-words">{message}</span>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          다시
        </Button>
      )}
    </div>
  );
}

export default function CustomerLedgerTemplate() {
  const examples = useLedgerExamples();
  // 지금 질문 — 예시·물은 것·최근 것 모두 { id, question, spec } 이다. 고르기 전에는 첫 예시(예시가 없으면 빈 화면).
  const [selected, setSelected] = useState<LedgerExample | null>(null);
  const [zoom, setZoom] = useState<LedgerZoom>('m');
  const [bin, setBin] = useState<LedgerBin | null>(null);
  const ask = useLedgerAsk();

  const example = selected ?? examples.data?.[0] ?? null;
  const query = useLedgerRun(example, zoom, bin);

  // 다른 질문을 고르면 앞서 물은 결과(안내·오류 줄)는 거둔다. 묻는 중이었으면 그 답도 버린다.
  const select = (item: LedgerExample) => {
    ask.reset();
    setSelected(item);
    setBin(null);
  };
  const askQuestion = (question: string) =>
    ask.mutate(question, {
      onSuccess: (outcome) => {
        if (outcome.kind === 'ok') select(outcome.item);
      },
    });
  const notice = askNotice({ outcome: ask.data, error: ask.error });
  const busy = query.isFetching || ask.isPending;

  // 마지막으로 받은 답. 단위·묶음을 바꾸는 동안이나 오류가 났을 때 화면이 비지 않게 들고 있는다.
  const [last, setLast] = useState<LedgerRun | null>(null);
  if (query.data && query.data !== last) setLast(query.data);
  const shown = example ? shownRun(last, query.data ?? null, example.id) : null;

  const failed = computeError({
    run: query.isError ? query.error : null,
    examples: examples.isError ? examples.error : null,
  });

  return (
    <StatisticsShell hideFilter hideCompanyRevenue hideTabQuestion>
      <div className="space-y-4">
        <Card className="border border-gray-200 bg-white py-0 shadow-sm">
          <CardContent className="space-y-5 p-5">
            <AskBox
              pending={ask.isPending}
              notice={notice?.tone === 'info' ? notice.text : null}
              onAsk={askQuestion}
              onPick={select}
            />
            {examples.data && examples.data.length > 0 && (
              <QuestionBar
                examples={examples.data}
                selectedId={example?.id ?? null}
                onSelect={select}
              />
            )}
            {example ? (
              <Reading
                key={example.id}
                example={example}
                today={shown?.result.today ?? kstToday()}
              />
            ) : (
              examples.isPending && <Skeleton className="h-24 w-full" />
            )}
          </CardContent>
        </Card>

        {notice?.tone === 'error' && (
          <ErrorLine
            message={notice.text}
            onRetry={
              notice.retry
                ? () => {
                    if (ask.variables !== undefined)
                      askQuestion(ask.variables);
                  }
                : undefined
            }
          />
        )}
        {failed && (
          <ErrorLine
            message={failed.text}
            onRetry={() =>
              failed.which === 'run'
                ? void query.refetch()
                : void examples.refetch()
            }
          />
        )}

        {example && shown ? (
          <div
            className={cn('space-y-4 transition-opacity', busy && 'opacity-50')}
            aria-busy={busy}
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
