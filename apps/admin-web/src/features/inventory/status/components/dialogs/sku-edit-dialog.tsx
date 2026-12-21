'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
  LIST_SMALL,
} from '@/components/common/list-styles';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useAddBarcode,
  useRemoveBarcode,
  useSku,
  useUpdateSku,
} from '@/lib/services/inventory';
import type {
  BarcodeDto,
  StockSummaryGroupSkuDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { useStockSave } from '../../hooks/use-stock-save';
import {
  addBarcodeErrorText,
  BARCODE_MAX,
  removeBarcodeErrorText,
  SKU_NAME_MAX,
  skuErrorText,
} from '../../utils/sku-write';
import { StockError } from '../../utils/stock-write';
import { LoadError } from '../load-error';

const notByEnter = (event: KeyboardEvent) => {
  if (event.key === 'Enter') event.preventDefault();
};

export function SkuEditDialog({
  sku: { skuId, skuName },
  warehouse,
  onClose,
  onDone,
}: {
  sku: Pick<StockSummaryGroupSkuDto, 'skuId' | 'skuName'>;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { canRun } = usePermissionCheck();
  const label = `${warehouse.name} ${skuName} 옵션 수정`;
  const { busy, error, setError, run, markStale, isOpen, isRunning } =
    useStockSave(label);
  const detail = useSku(skuId, {
    refetchOnMount: 'always',
    networkMode: 'always',
    retry: false,
  });
  const update = useUpdateSku({ networkMode: 'always' });
  const addBarcode = useAddBarcode({ networkMode: 'always' });
  const removeBarcode = useRemoveBarcode({ networkMode: 'always' });
  const codeInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [removing, setRemoving] = useState<BarcodeDto | null>(null);
  const [message, setMessage] = useState('');

  const current = detail.data;
  const loaded = !!current && detail.isFetchedAfterMount;
  const ready = loaded && !detail.isError && !detail.isFetching && !busy;
  const shownName = name ?? current?.name ?? '';
  const nextName = shownName.trim();
  const canRename = canRun(useUpdateSku);
  const canAdd = canRun(useAddBarcode);
  const canRemove = canRun(useRemoveBarcode);

  const send = (
    work: () => Promise<unknown>,
    errorText: (err: unknown) => string,
    doneText: string,
    show: () => void
  ) => {
    setMessage('');
    void run(async () => {
      markStale();

      try {
        await work();
      } catch (err) {
        if (isOpen()) await detail.refetch({ cancelRefetch: false });

        throw new StockError(errorText(err));
      }

      if (!isOpen()) {
        toast.success(`${label}: ${doneText}`);

        return;
      }

      show();
    });
  };

  const save = () => {
    if (!ready || removing || !nextName) return;

    if (nextName === current.name.trim()) {
      onClose();

      return;
    }

    const doneText = '옵션 정보를 바꿨어요';

    send(
      () => update.mutateAsync({ id: skuId, data: { name: nextName } }),
      skuErrorText,
      doneText,
      () => onDone(doneText)
    );
  };

  const add = () => {
    const barcode = code.trim();

    if (!canAdd) return;

    codeInput.current?.focus();

    if (isRunning()) {
      setError(
        '앞 바코드를 처리하는 중이에요. 방금 찍은 바코드는 다시 찍어 주세요'
      );

      return;
    }

    if (removing) {
      setError('위 물음에 먼저 답하고, 방금 찍은 바코드는 다시 찍어 주세요');

      return;
    }

    if (!barcode) return;

    setCode('');

    if (!ready) {
      setError('옵션 정보를 불러온 뒤 바코드를 다시 찍어 주세요');

      return;
    }

    if (current.barcodes.some((row) => row.barcode === barcode)) {
      setError(`${barcode} 바코드는 이 옵션에 이미 있어요`);

      return;
    }

    if (barcode.length > BARCODE_MAX) {
      setError(`바코드는 ${BARCODE_MAX}자까지 넣을 수 있어요`);

      return;
    }

    const doneText = `${barcode} 바코드를 추가했어요`;

    send(
      () => addBarcode.mutateAsync({ skuId, data: { barcode } }),
      (err) => addBarcodeErrorText(err, barcode),
      doneText,
      () => setMessage(doneText)
    );
  };

  const askRemove = (row: BarcodeDto | null) => {
    setRemoving(row);
    setCode('');
    setError('');
    setMessage('');
    codeInput.current?.focus();
  };

  const remove = () => {
    if (!removing || !ready || !canRemove) return;

    const { id, barcode } = removing;
    const doneText = `${barcode} 바코드를 삭제했어요`;

    askRemove(null);
    send(
      () => removeBarcode.mutateAsync({ skuId, barcodeId: id }),
      (err) => removeBarcodeErrorText(err, barcode),
      doneText,
      () => setMessage(doneText)
    );
  };

  return (
    <ListDialog
      title="옵션 수정"
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[560px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={!ready || !!removing || !nextName || !canRename}
            onClick={save}
            onKeyDown={notByEnter}
          >
            저장
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={busy}
            onClick={onClose}
          >
            닫기
          </button>
        </>
      }
    >
      {detail.isError && (
        <LoadError
          title="옵션 정보를 불러오지 못했어요"
          error={detail.error}
          onRetry={() => void detail.refetch()}
        />
      )}
      {removing && (
        <Notice tone="info">
          <NoticeLine>{`${removing.barcode} 바코드를 삭제할까요?`}</NoticeLine>
          <li className="flex gap-1 pt-2">
            <button
              type="button"
              className={LIST_SMALL}
              disabled={!ready || !canRemove}
              onClick={remove}
              onKeyDown={notByEnter}
            >
              바코드 삭제
            </button>
            <button
              type="button"
              className={LIST_SMALL}
              onClick={() => askRemove(null)}
              onKeyDown={notByEnter}
            >
              취소
            </button>
          </li>
        </Notice>
      )}

      <table className={LIST_FORM_TABLE}>
        <tbody>
          <tr>
            <th scope="row">옵션명</th>
            <td>
              <input
                className={cn(LIST_INPUT, 'w-full')}
                aria-label="옵션명"
                maxLength={SKU_NAME_MAX}
                value={shownName}
                disabled={!loaded || busy || !canRename}
                onChange={(event) => setName(event.target.value)}
              />
            </td>
          </tr>
          <tr>
            <th scope="row">바코드</th>
            <td>
              {!current && !detail.isError && '불러오는 중이에요'}
              {current?.barcodes.length === 0 && '-'}
              <ul className="space-y-1">
                {current?.barcodes.map((row) => (
                  <li key={row.id} className="flex items-center gap-2">
                    <span>{row.barcode}</span>
                    {row.isPrimary ? (
                      <span className="text-[#666]">대표</span>
                    ) : (
                      <button
                        type="button"
                        className={LIST_SMALL}
                        aria-label={`${row.barcode} 삭제`}
                        disabled={!ready || !!removing || !canRemove}
                        onClick={() => askRemove(row)}
                        onKeyDown={notByEnter}
                      >
                        삭제
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </td>
          </tr>
          <tr>
            <th scope="row">바코드 추가</th>
            <td>
              <div className="flex items-center gap-1">
                <input
                  ref={codeInput}
                  autoFocus
                  readOnly={busy || !!removing}
                  className={cn(LIST_INPUT, 'min-w-0 flex-1')}
                  aria-label="바코드 추가"
                  value={code}
                  disabled={!canAdd}
                  onChange={(event) => setCode(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.nativeEvent.isComposing)
                      return;

                    event.preventDefault();
                    add();
                  }}
                />
                <button
                  type="button"
                  className={LIST_SMALL}
                  disabled={!ready || !!removing || !code.trim() || !canAdd}
                  onClick={add}
                >
                  추가
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>

      {error && (
        <p role="alert" className="mt-2.5 text-[13px] text-[#a94442]">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="mt-2.5 text-[13px] font-bold">
          {message}
        </p>
      )}
    </ListDialog>
  );
}
