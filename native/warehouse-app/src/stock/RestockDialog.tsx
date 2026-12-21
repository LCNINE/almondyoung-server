import { useState } from 'react';
import { useSetRestockDate } from './api';
import { runEach, targetName, type BatchResult } from './batch';
import { FormRow, StockWindow } from './StockWindow';
import type { StockGroup, StockSku } from './types';

type Target = { group: StockGroup; sku: StockSku };

interface Item {
  variantId: string | null;
  target: Target;
}

const NOT_LINKED = '쇼핑몰 상품에 연결 안 된 옵션이에요';

function itemsOf(targets: Target[]): Item[] {
  const seen = new Set<string>();
  const items: Item[] = [];

  for (const target of targets) {
    if (!target.sku.variantIds.length) {
      items.push({ variantId: null, target });
      continue;
    }

    for (const variantId of target.sku.variantIds) {
      if (seen.has(variantId)) {
        continue;
      }

      seen.add(variantId);
      items.push({ variantId, target });
    }
  }

  return items;
}

export function RestockDialog({
  targets,
  onClose,
  onDone,
}: {
  targets: Target[];
  onClose(): void;
  onDone(result: BatchResult): void;
}) {
  const setRestock = useSetRestockDate();
  const [date, setDate] = useState('');
  const [approximate, setApproximate] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async (
    restockDate: string | null,
    restockApproximate: boolean
  ) => {
    if (busy) {
      return;
    }

    setBusy(true);

    const result = await runEach(
      itemsOf(targets),
      ({ target }) => targetName(target),
      async ({ variantId }) => {
        if (!variantId) {
          return { skip: NOT_LINKED };
        }

        await setRestock.mutateAsync({
          variantId,
          restockDate,
          restockApproximate,
        });

        return 'done';
      }
    );

    onDone(result);
  };

  return (
    <StockWindow
      title="입고예정일 설정"
      size="w1"
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      footer={
        <>
          <button
            type="button"
            className="btn dark"
            disabled={!date || busy}
            onClick={() => void save(date, approximate)}
          >
            저장
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void save(null, false)}
          >
            날짜 지우기
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onClose}
          >
            닫기
          </button>
        </>
      }
    >
      <FormRow label="입고예정일">
        <input
          className="field"
          type="date"
          aria-label="입고예정일"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <label className="chk" style={{ marginLeft: 10 }}>
          <input
            type="checkbox"
            aria-label="대략적인 날짜"
            checked={approximate}
            onChange={(e) => setApproximate(e.target.checked)}
          />
          대략적인 날짜
        </label>
      </FormRow>
    </StockWindow>
  );
}
