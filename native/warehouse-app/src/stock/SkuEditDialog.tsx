import { useRef, useState } from 'react';
import {
  barcodeErrorText,
  stockErrorText,
  useAddBarcode,
  useFreshSkuDetail,
  useRemoveBarcode,
  useSkuChanged,
  useUpdateSku,
} from './api';
import { FormRow, StockWindow } from './StockWindow';

export function SkuEditDialog({
  skuId,
  onClose,
  onDone,
}: {
  skuId: string;
  onClose(): void;
  onDone(msg: string): void;
}) {
  const detail = useFreshSkuDetail(skuId);
  const update = useUpdateSku();
  const addBarcode = useAddBarcode();
  const removeBarcode = useRemoveBarcode();
  const changed = useSkuChanged();
  const [name, setName] = useState<string | null>(null);
  const [barcode, setBarcode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const current = detail.data;
  const ready =
    !!current &&
    detail.isFetchedAfterMount &&
    !detail.isError &&
    detail.fetchStatus === 'idle' &&
    !busy;
  const shown = name ?? current?.name ?? '';
  const trimmed = shown.trim();
  const newBarcode = barcode.trim();

  const run = async (
    work: () => Promise<void>,
    errorText: (e: unknown) => string
  ) => {
    if (!ready || running.current) {
      return;
    }

    running.current = true;
    setBusy(true);
    setError('');

    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (!current || trimmed === current.name) {
        onClose();

        return;
      }

      await update.mutateAsync({ skuId, body: { name: trimmed } });
      await changed(skuId);
      onDone('옵션 정보를 바꿨어요');
    }, stockErrorText);

  const add = () =>
    run(async () => {
      if (!newBarcode) {
        return;
      }

      await addBarcode.mutateAsync({ skuId, barcode: newBarcode });
      setBarcode('');
    }, barcodeErrorText);

  const remove = (barcodeId: string) =>
    run(async () => {
      await removeBarcode.mutateAsync({ skuId, barcodeId });
    }, stockErrorText);

  const close = () => {
    if (!busy) {
      onClose();
    }
  };

  return (
    <StockWindow
      title="옵션 수정"
      size="w1"
      error={error || (detail.error ? stockErrorText(detail.error) : undefined)}
      onClose={close}
      footer={
        <>
          <button
            type="button"
            className="btn dark"
            disabled={!ready || !trimmed}
            onClick={() => void save()}
          >
            저장
          </button>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            닫기
          </button>
        </>
      }
    >
      <FormRow label="옵션명">
        <input
          className="field"
          aria-label="옵션명"
          value={shown}
          disabled={!current}
          onChange={(e) => setName(e.target.value)}
        />
      </FormRow>
      <FormRow label="바코드">
        <div>
          {current?.barcodes.map((b) => (
            <div key={b.id}>
              <span className="wval">{b.barcode}</span>
              {b.isPrimary ? (
                <span className="sub"> 대표</span>
              ) : (
                <>
                  {' '}
                  <button
                    type="button"
                    className="tl"
                    aria-label={`${b.barcode} 삭제`}
                    disabled={!ready}
                    onClick={() => void remove(b.id)}
                  >
                    삭제
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      </FormRow>
      <FormRow label="바코드 추가">
        <input
          className="field"
          aria-label="바코드 추가"
          value={barcode}
          onChange={(e) => setBarcode(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void add();
            }
          }}
        />{' '}
        <button
          type="button"
          className="btn"
          disabled={!ready || !newBarcode}
          onClick={() => void add()}
        >
          추가
        </button>
      </FormRow>
    </StockWindow>
  );
}
