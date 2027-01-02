'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { LedgerExample } from '@/lib/api/domains/analytics/ledger';
import { useLedgerMatched } from '@/lib/services/analytics/ledger';
import { won, withToday } from '../lib/format';
import { screenMessage } from '../lib/screen-state';

/**
 * 어느 질문이든 늘 붙는 한계 — 답의 숫자를 읽기 전에 알아야 하는 것(설계 §6·§8).
 * ai 지시문(ledger-prompt.ts)이 «화면이 늘 붙이는 것» 으로 같은 다섯 주제를 적는다 — 하나를 바꾸면 둘 다 고친다.
 */
const LEDGER_STANDING_CAVEATS = [
  '과거 주문(마켓·옛 자사몰)은 취소·반품이 빠지지 않았습니다',
  '과거 주문의 날짜는 주문한 날이 아니라 수집한 날일 수 있어 월보다 잘게 보지 않습니다',
  '안심번호로만 들어온 주문은 고객을 묶을 수 없어 빠졌습니다',
  '광고 수신 동의는 회원만 알아 명단을 문자에 쓰려면 받는 쪽에서 따로 걸러야 합니다',
  '자사몰 주문은 전체 취소된 주문만 빠지고 부분 취소·반품은 빠지지 않았습니다',
];

function Fold({
  label,
  open,
  onToggle,
  children,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex cursor-pointer items-center gap-1 text-sm text-gray-600 hover:text-gray-900"
      >
        <Icon className="h-4 w-4" />
        {label}
      </button>
      {open && <div className="mt-2 pl-5">{children}</div>}
    </div>
  );
}

function MatchedNames({ example }: { example: LedgerExample }) {
  const [open, setOpen] = useState(false);
  const { data, isError, error } = useLedgerMatched(example, open);
  const message = isError ? screenMessage(error) : null;
  return (
    <Fold
      label={
        data
          ? `걸린 상품 이름 ${data.count.toLocaleString('ko-KR')}개`
          : '걸린 상품 이름'
      }
      open={open}
      onToggle={() => setOpen(!open)}
    >
      {data ? (
        <>
          <ul className="gap-x-8 text-sm md:columns-2 xl:columns-3">
            {data.names.map((item) => (
              <li
                key={item.name}
                className="flex break-inside-avoid justify-between gap-3 py-0.5"
              >
                <span className="min-w-0 truncate" title={item.name}>
                  {item.name}
                </span>
                <span className="shrink-0 tabular-nums text-gray-500">
                  {won(item.amount)}
                </span>
              </li>
            ))}
          </ul>
          {data.count > data.names.length && (
            <p className="mt-1 text-sm text-gray-500">
              외 {(data.count - data.names.length).toLocaleString('ko-KR')}개
            </p>
          )}
        </>
      ) : isError ? (
        message && <p className="text-sm text-red-600">{message}</p>
      ) : (
        <p className="text-sm text-gray-500">불러오는 중…</p>
      )}
    </Fold>
  );
}

export function Reading({
  example,
  today,
}: {
  example: LedgerExample;
  today: string;
}) {
  const [caveatsOpen, setCaveatsOpen] = useState(false);
  const { reading, caveats, product_pattern: pattern } = example.spec;
  return (
    <div className="space-y-3">
      <h2 className="text-xl font-semibold text-gray-900">
        {example.question}
      </h2>
      {reading && reading.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="text-gray-500">이렇게 읽었습니다</span>
          {reading.map(([label, text], index) => (
            <span
              key={`${index}-${label}`}
              className="flex items-center gap-1.5"
            >
              <span className="text-gray-500">{label}</span>
              <span className="rounded bg-gray-100 px-2 py-0.5 font-medium text-gray-900">
                {withToday(text, today)}
              </span>
            </span>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Fold
          label="조심할 점"
          open={caveatsOpen}
          onToggle={() => setCaveatsOpen(!caveatsOpen)}
        >
          <ul className="list-disc space-y-1 pl-4 text-sm text-gray-700">
            {[...(caveats ?? []), ...LEDGER_STANDING_CAVEATS].map(
              (caveat, index) => (
                <li key={`${index}-${caveat}`}>{withToday(caveat, today)}</li>
              )
            )}
          </ul>
        </Fold>
        {pattern && <MatchedNames example={example} />}
      </div>
    </div>
  );
}
