'use client';

import { createPortal } from 'react-dom';
import type { LedgerZoom } from '@/lib/api/domains/analytics/ledger';
import { useLedgerCell } from '@/lib/services/analytics/ledger';
import { formatScalar } from '../lib/format';
import { periodTitle } from '../lib/periods';
import { screenMessage } from '../lib/screen-state';

export interface CellTarget {
  key: string;
  period: string;
  /** 격자 칸의 금액 */
  amount: number;
  rect: { left: number; top: number; bottom: number };
}

const WIDTH = 320;
/** 상품 8줄까지의 높이 — 아래에 이만큼 없으면 칸 위로 띄운다. */
const ROOM = 280;
const GAP = 6;

const money = (amount: number) => formatScalar(amount, { money: true });

/** 칸에 올렸을 때 뜨는 상자: 그 고객이 그 기간에 산 것. */
export function CellDetails({
  target,
  zoom,
}: {
  target: CellTarget;
  zoom: LedgerZoom;
}) {
  const { key, period, amount, rect } = target;
  const { data, isError, error } = useLedgerCell(key, period, zoom, true);
  const above = rect.bottom + ROOM > window.innerHeight && rect.top > ROOM;
  const message = isError ? screenMessage(error) : null;
  return createPortal(
    <div
      className="pointer-events-none fixed z-50 rounded-md border border-gray-200 bg-white p-3 text-sm shadow-lg"
      style={{
        width: WIDTH,
        left: Math.max(
          GAP,
          Math.min(rect.left, window.innerWidth - WIDTH - 16)
        ),
        ...(above
          ? { bottom: window.innerHeight - rect.top + GAP }
          : { top: rect.bottom + GAP }),
      }}
    >
      <p className="truncate text-gray-500">{key}</p>
      <p className="font-medium tabular-nums text-gray-900">
        {periodTitle(period, zoom)} · {money(amount)}
      </p>
      {data ? (
        <>
          {/* 상품으로 거른 질문은 칸에 그 상품 금액만 있다 — 아래 목록은 그 기간에 산 것 전부라 합을 따로 적는다. */}
          {data.amount !== amount && (
            <p className="tabular-nums text-gray-500">
              그 기간 전부 {money(data.amount)}
            </p>
          )}
          <ul className="mt-2 space-y-0.5">
            {data.items.map((item) => (
              <li key={item.name} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{item.name}</span>
                <span className="shrink-0 tabular-nums text-gray-600">
                  {money(item.amount)}
                </span>
              </li>
            ))}
          </ul>
          {data.count > data.items.length && (
            <p className="mt-1 text-gray-500">
              외 {(data.count - data.items.length).toLocaleString('ko-KR')}
            </p>
          )}
        </>
      ) : isError ? (
        message && <p className="mt-2 text-red-600">{message}</p>
      ) : (
        <p className="mt-2 text-gray-500">불러오는 중…</p>
      )}
    </div>,
    document.body
  );
}
