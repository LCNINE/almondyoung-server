import { useRef, useState } from 'react';
import { useWarehouse } from '../app/warehouse-context';
import { useWorkPermissions } from '../core/operations/useWorkCapabilities';
import { SaveToast, useSaveToast } from '../domains/inbound/SaveToast';
import {
  barcodeErrorText,
  stockErrorText,
  useAddBarcode,
  useFreshSkuDetail,
  useRemoveBarcode,
  useSkuChanged,
  useUpdateSku,
} from './api';
import type { QueueReceipt } from './labelQueue';
import { ShelfChangeDialog } from './ShelfChangeDialog';
import { ShelfHistoryDialog } from './ShelfHistoryDialog';
import { FormRow, StockWindow, useFocusBack } from './StockWindow';
import { useUsualShelf } from './usualShelf';

export function SkuEditDialog({
  skuId,
  groupName,
  onReceipt,
  onClose,
  onDone,
}: {
  skuId: string;
  groupName: string;
  /** 정해진 선반이 바뀔 수 있어 아래 창이 그 상품을 다시 읽게 한다 */
  onReceipt?(receipt: QueueReceipt): void;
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
  const { warehouseId } = useWarehouse();
  const shelf = useUsualShelf(skuId, warehouseId);
  const canChangeShelf =
    useWorkPermissions().data?.inboundShipmentOperate === true;
  const [opened, setOpened] = useState<{
    kind: 'change' | 'history';
    warehouseId: string;
  } | null>(null);
  const { toast, show } = useSaveToast();
  const running = useRef(false);
  useFocusBack();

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

  const openShelf = (kind: 'change' | 'history') => {
    if (warehouseId) setOpened({ kind, warehouseId });
  };

  return (
    <>
      <SaveToast toast={toast} />
      <StockWindow
        title="옵션 수정"
        size="wedit"
        covered={opened !== null}
        error={
          error || (detail.error ? stockErrorText(detail.error) : undefined)
        }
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
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={close}
            >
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
        <FormRow label="정해진 선반">
          {canChangeShelf ? (
            <button
              type="button"
              className="shelfbtn"
              aria-label={`정해진 선반 ${shelf}, 눌러서 바꾸기`}
              title="눌러서 선반 바꾸기"
              disabled={busy || !current || !warehouseId}
              onClick={() => openShelf('change')}
            >
              <span>{shelf}</span>
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 20h4L19 9l-4-4L4 16z" />
              </svg>
            </button>
          ) : (
            <span className="wval shelftext">{shelf}</span>
          )}
          <button
            type="button"
            className="btn"
            disabled={busy || !current || !warehouseId}
            onClick={() => openShelf('history')}
          >
            선반 내역
          </button>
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
      {opened?.kind === 'change' && current && (
        <ShelfChangeDialog
          skuId={skuId}
          skuName={current.name}
          warehouseId={opened.warehouseId}
          onReceipt={onReceipt}
          onClose={() => setOpened(null)}
          onDone={(detail) => {
            setOpened(null);
            show({ kind: 'ok', detail });
          }}
        />
      )}
      {opened?.kind === 'history' && current && (
        <ShelfHistoryDialog
          skuId={skuId}
          groupName={groupName}
          skuName={current.name}
          warehouseId={opened.warehouseId}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
