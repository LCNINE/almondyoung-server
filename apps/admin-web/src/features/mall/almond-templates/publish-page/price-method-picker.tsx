'use client';

import { won } from '../publish/publish-model';
import { Chip, type OptionRow } from '../publish/step-options';
import {
  PRICE_TIMES,
  TABLE_FALLBACK_TIMES,
  type PriceMethod,
} from './kind-defaults';

interface PriceMethodPickerProps {
  tableLabel: string | null;
  method: PriceMethod;
  onMethod: (method: PriceMethod) => void;
  rows: OptionRow[];
  // 가격표 방식에서 표에 없어 원가 배수로 채운 조합 수
  outsideTable: number;
}

export function PriceMethodPicker({
  tableLabel,
  method,
  onMethod,
  rows,
  outsideTable,
}: PriceMethodPickerProps) {
  const sample = rows.find(
    (r) => typeof r.cost === 'number' && !r.edited && !r.key.includes('+')
  );
  const kept = rows.filter((r) => r.edited).length;

  return (
    <div>
      <div className="mb-2 flex items-baseline gap-2 font-medium">
        가격 정하는 방법{' '}
        <span className="text-muted-foreground text-xs font-normal">
          고른 방법으로 판매가를 채워요
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {tableLabel && (
          <Chip on={method === 'table'} onClick={() => onMethod('table')}>
            {tableLabel}
          </Chip>
        )}
        {PRICE_TIMES.map((t) => (
          <Chip key={t} on={method === t} onClick={() => onMethod(t)}>
            원가 {t}배
          </Chip>
        ))}
      </div>
      <div className="bg-muted/50 mt-2.5 rounded-lg px-3 py-2.5">
        {sample && typeof sample.cost === 'number' ? (
          <>
            예) {sample.label}: 원가 {won(sample.cost)} → 판매가{' '}
            <b>{won(sample.price)}</b>
            {method === 'table' ? ' (가격표)' : ' (100원 단위로 올림)'}
          </>
        ) : (
          '견적을 받으면 판매가를 채워요.'
        )}
        {method === 'table' && outsideTable > 0 && (
          <div className="text-muted-foreground text-xs">
            가격표에 없는 조합 {outsideTable}개는 원가 {TABLE_FALLBACK_TIMES}
            배로 채웠어요
          </div>
        )}
        {kept > 0 && (
          <div className="text-muted-foreground text-xs">
            직접 고친 {kept}칸은 그대로 뒀어요
          </div>
        )}
      </div>
    </div>
  );
}
