import type { StockEventTotalsDto } from '@/lib/types/dto/inventory';
import { numberText } from '../../utils/stock-row';

const EMPTY: StockEventTotalsDto = {
  inQty: 0,
  outQty: 0,
  moveQty: 0,
  inAmount: 0,
  outAmount: 0,
};

export function TotalsBar({
  total,
  totals = EMPTY,
  showCost,
  unknown,
}: {
  total: number;
  totals: StockEventTotalsDto | undefined;
  showCost: boolean;
  /** 지금 조건의 값을 아직 못 읽었다 */
  unknown: boolean;
}) {
  const { inQty, outQty, moveQty, inAmount, outAmount } = totals;
  const text = (value: number) => (unknown ? '-' : numberText(value));

  return (
    <div role="group" aria-label="합계" className="inline-flex flex-wrap gap-1">
      <Box items={[['총', `${text(total)}건`]]} />
      <Box
        items={[
          ['입고수량', text(inQty)],
          ['출고수량', text(outQty)],
          ['이동수량', text(moveQty)],
        ]}
      />
      {showCost && inAmount !== undefined && outAmount !== undefined && (
        <Box
          items={[
            ['총 입고금액', `${text(inAmount)}원`],
            ['총 출고금액', `${text(outAmount)}원`],
          ]}
        />
      )}
    </div>
  );
}

function Box({ items }: { items: [label: string, value: string][] }) {
  return (
    <span className="inline-flex h-7 border border-[#ccc] leading-[26px]">
      {items.map(([label, value]) => (
        <span key={label} className="inline-flex">
          <b className="bg-[#eee] px-2.5 font-normal">{label}</b>
          <span className="px-2.5">{value}</span>
        </span>
      ))}
    </span>
  );
}
