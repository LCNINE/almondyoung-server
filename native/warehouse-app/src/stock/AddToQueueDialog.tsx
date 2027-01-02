import { useState } from 'react';
import { LABEL_MAX_COPIES } from '@packages/domain-types/inventory-label';
import { SCANNED_INTO_QTY, scannedIntoQty, stockErrorText } from './api';
import { useAddToLabelQueue } from './labelQueue';
import { FormRow, StockWindow } from './StockWindow';
import type { StockGroup, StockSku } from './types';

const digits = (v: string) => v.replace(/[^0-9]/g, '');

export function AddToQueueDialog({
  rows,
  onClose,
  onDone,
}: {
  rows: Array<{ group: StockGroup; sku: StockSku }>;
  onClose(): void;
  onDone(message: string): void;
}) {
  const add = useAddToLabelQueue();
  const [copies, setCopies] = useState<Record<string, string>>({});
  const [all, setAll] = useState('1');
  const [error, setError] = useState('');

  const save = async () => {
    const typed = rows.map(({ sku }) => copies[sku.skuId] ?? '1');

    if (typed.some(scannedIntoQty)) return setError(SCANNED_INTO_QTY);

    const items = rows.map(({ sku }, i) => ({
      skuId: sku.skuId,
      copies: Number(typed[i]),
      received: false,
    }));

    if (items.some((i) => !(i.copies >= 1 && i.copies <= LABEL_MAX_COPIES)))
      return setError(`매수는 1~${LABEL_MAX_COPIES}장으로 넣어 주세요`);

    try {
      await add.mutateAsync(items);
      onDone(`인쇄대기에 ${items.length}줄을 넣었어요`);
    } catch (err) {
      setError(stockErrorText(err));
    }
  };

  return (
    <StockWindow
      title="인쇄대기에 추가"
      size="w2"
      onClose={onClose}
      error={error}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            닫기
          </button>
          <button
            type="button"
            className="btn dark"
            disabled={add.isPending || !rows.length}
            onClick={() => void save()}
          >
            {`${rows.length}줄 추가`}
          </button>
        </>
      }
    >
      <div className="wbox">
        <FormRow label="매수">
          <input
            className="qty"
            aria-label="전체 매수"
            inputMode="numeric"
            value={all}
            onChange={(e) => setAll(digits(e.target.value))}
          />
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              setCopies(
                Object.fromEntries(rows.map(({ sku }) => [sku.skuId, all]))
              )
            }
          >
            전체적용
          </button>
        </FormRow>
      </div>
      <div className="wbox">
        <table>
          <thead>
            <tr>
              <th scope="col">상품명</th>
              <th scope="col">옵션명</th>
              <th scope="col">상품코드</th>
              <th scope="col" className="n">
                매수
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ group, sku }) => (
              <tr key={sku.skuId}>
                <td>{group.groupName}</td>
                <td>{sku.skuName}</td>
                <td className="code">{sku.skuCode}</td>
                <td className="n">
                  <input
                    className="qty"
                    inputMode="numeric"
                    aria-label={`${sku.skuName} 매수`}
                    value={copies[sku.skuId] ?? '1'}
                    onChange={(e) =>
                      setCopies({
                        ...copies,
                        [sku.skuId]: digits(e.target.value),
                      })
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </StockWindow>
  );
}
