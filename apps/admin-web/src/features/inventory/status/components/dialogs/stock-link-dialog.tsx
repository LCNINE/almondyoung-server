'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import { skuGroupsClient } from '@/lib/api/domains/inventory/sku-groups.client';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { inventoryQueryKeys, useUpdateSku } from '@/lib/services/inventory';
import type {
  StockSummaryGroupDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import {
  canLink,
  useStockLinkBatch,
  type StockLink,
  type StockLinkOption,
} from '../../hooks/use-stock-link-batch';
import { useStockSave } from '../../hooks/use-stock-save';
import type { BatchResult } from '../../utils/batch';
import { LoadError } from '../load-error';

const CHOICES: { value: StockLink; label: string; text: string }[] = [
  { value: 'physical', label: '사용', text: '재고 수량만큼만 팔아요' },
  {
    value: 'infinite',
    label: '미사용',
    text: '재고와 상관없이 계속 팔아요',
  },
];

export const linkedText = (result: BatchResult) => `${result.done}개 바꿨어요`;

async function readOptions({
  groupId,
  skus,
}: StockSummaryGroupDto): Promise<StockLinkOption[]> {
  if (!groupId) return skus;

  const { members } = await skuGroupsClient.getSkuGroupMembers(groupId);

  return Promise.all(
    members.map(async ({ id }) => {
      const shown = skus.find((sku) => sku.skuId === id);

      if (shown) return shown;

      const { name, stockType } = await skusClient.getSku(id);

      return { skuId: id, skuName: name, stockType };
    })
  );
}

function sameLink(options: StockLinkOption[]): StockLink | null {
  const types = new Set(options.filter(canLink).map((sku) => sku.stockType));

  if (types.size !== 1) return null;

  return types.has('infinite') ? 'infinite' : 'physical';
}

export function StockLinkDialog({
  group,
  warehouse,
  onClose,
  onResult,
}: {
  group: StockSummaryGroupDto;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  onClose: () => void;
  onResult: (result: BatchResult) => void;
}) {
  const { canRun } = usePermissionCheck();
  const label = `${warehouse.name} ${group.groupName} 재고연동`;
  const { busy, run, assertOpen, isOpen } = useStockSave(label);
  const link = useStockLinkBatch();
  const [picked, setPicked] = useState<StockLink | null>(null);
  const options = useQuery({
    queryKey: [
      ...inventoryQueryKeys.stocks,
      'link-options',
      group.groupId ?? group.skus[0]?.skuId,
    ],
    queryFn: () => readOptions(group),
    refetchOnMount: 'always',
    networkMode: 'always',
    gcTime: 0,
    retry: false,
  });

  const skus = options.data ?? [];
  const choice = picked ?? sameLink(skus);
  const ready = options.isSuccess && (busy || !options.isFetching);
  const hidden = skus.filter(
    ({ skuId }) => !group.skus.some((sku) => sku.skuId === skuId)
  ).length;
  const kept = skus.filter((sku) => !canLink(sku)).length;

  const save = () => {
    if (!choice || !ready) return;

    void run(async () => {
      const result = await link.run(
        skus.map((sku) => ({ group, sku })),
        choice,
        assertOpen
      );

      if (isOpen()) {
        onResult(result);

        return;
      }

      const failed = result.failed.map(
        ({ name, reason }) => `${name}: ${reason}`
      );
      const text = [linkedText(result), ...failed].join('. ');

      toast[failed.length > 0 ? 'error' : 'success'](`${label}: ${text}`);
    });
  };

  return (
    <ListDialog
      title="재고연동"
      onClose={onClose}
      locked={busy}
      className="sm:max-w-[520px]"
      footer={
        <>
          <button
            type="button"
            className={LIST_BUTTON_PRIMARY}
            disabled={busy || !ready || !choice || !canRun(useUpdateSku)}
            onClick={save}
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
      {options.isError && (
        <LoadError
          title="옵션을 불러오지 못했어요"
          error={options.error}
          onRetry={() => void options.refetch()}
        />
      )}
      {!ready && !options.isError && <p>불러오는 중이에요</p>}
      {ready && (
        <>
          <p className="mb-2.5">
            <b>{group.groupName}</b> <b>옵션 {skus.length}개</b>에 한꺼번에
            적용돼요
          </p>
          {hidden > 0 && (
            <p className="mb-2.5">
              {`목록에 안 보이는 옵션 ${hidden}개도 함께 바뀌어요`}
            </p>
          )}
          {kept > 0 && (
            <p className="mb-2.5">
              {`직배송·위탁 옵션 ${kept}개는 바꾸지 않아요`}
            </p>
          )}
        </>
      )}

      <table className={LIST_FORM_TABLE}>
        <tbody>
          {CHOICES.map(({ value, label, text }) => (
            <tr key={value}>
              <th scope="row">{label}</th>
              <td>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="stock-link"
                    checked={ready && choice === value}
                    disabled={busy || !ready}
                    onChange={() => setPicked(value)}
                  />
                  {text}
                </label>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ListDialog>
  );
}
