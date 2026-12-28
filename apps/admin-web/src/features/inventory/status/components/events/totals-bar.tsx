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
}: {
  total: number;
  totals: StockEventTotalsDto | undefined;
  showCost: boolean;
}) {
  const { inQty, outQty, moveQty, inAmount, outAmount } = totals;

  return (
    <div role="group" aria-label="합계" className="inline-flex flex-wrap gap-1">
      <Box items={[['총', `${numberText(total)}건`]]} />
      <Box
        items={[
          ['입고수량', numberText(inQty)],
          ['출고수량', numberText(outQty)],
          ['이동수량', numberText(moveQty)],
        ]}
      />
      {showCost && inAmount !== undefined && outAmount !== undefined && (
        <Box
          items={[
            ['총 입고금액', `${numberText(inAmount)}원`],
            ['총 출고금액', `${numberText(outAmount)}원`],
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
