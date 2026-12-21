'use client';

import { useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { LIST_BUTTON } from '@/components/common/list-styles';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SkuLabelDialog } from '@/features/inventory/labels/components/sku-label-dialog';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import { userApi } from '@/lib/api/domains/users';
import { authQueryKeys } from '@/lib/services/auth';
import { getServerDenyMessage } from '@/lib/api/server-error';
import type { StockTarget } from '../../utils/selection';
import {
  fetchAllStockGroups,
  saveStockWorkbook,
  stockSheetRows,
} from '../../utils/stock-export';
import { toStockQuery, type StockListState } from '../../utils/stock-query';
import { dayText } from '../../utils/stock-row';

const EXPORT_LIMIT = 100;
const PERMISSION_WAIT_MS = 5000;

export function ExportMenu({
  state,
  settled,
  picked,
  showCost,
  canViewCost,
}: {
  state: StockListState;
  settled: boolean;
  picked: StockTarget[];
  showCost: boolean;
  canViewCost: boolean;
}) {
  const [percent, setPercent] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();
  const alive = useRef(true);
  const running = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const costAllowed = useRef(canViewCost);

  costAllowed.current = canViewCost;

  useEffect(() => {
    alive.current = true;

    return () => {
      alive.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const busy = percent !== null || saving;
  const blocked = !settled || !state.warehouseId || busy;
  const costReadable = async (wanted: boolean) => {
    if (!wanted) return false;

    try {
      const mine = await Promise.race([
        userApi.getMyPermissions(),
        new Promise<null>((resolve) => {
          timer.current = setTimeout(() => resolve(null), PERMISSION_WAIT_MS);
        }),
      ]);

      if (!mine) return false;

      const allowed = mine.permissions.has('inventory.cost.read');

      if (!allowed && alive.current) {
        void queryClient.invalidateQueries({
          queryKey: authQueryKeys.myPermissions(),
        });
      }

      return allowed;
    } catch {
      return false;
    } finally {
      clearTimeout(timer.current);
    }
  };
  const today = () => dayText(new Date().toISOString());

  const downloadAll = async () => {
    if (blocked || running.current) return;

    running.current = true;

    const query = toStockQuery(state, EXPORT_LIMIT);

    setPercent(0);

    try {
      const { groups, showCost: withCost } = await fetchAllStockGroups(
        query,
        (next) => stocksClient.getStockSummaryByGroup(next),
        (next) => {
          if (alive.current) setPercent(next);
        },
        () => !alive.current
      );

      if (!alive.current) return;

      const targets = groups.flatMap((group) =>
        group.skus.map((sku) => ({ group, sku }))
      );

      if (targets.length === 0) {
        toast.info('내려받을 상품이 없어요');

        return;
      }

      const withCostNow = await costReadable(withCost && costAllowed.current);

      if (!alive.current) return;

      saveStockWorkbook(stockSheetRows(targets, withCostNow), today());
      toast.success(
        `${targets.length.toLocaleString('ko-KR')}줄을 내려받았어요`
      );
    } catch (error) {
      if (alive.current) {
        toast.error(
          getServerDenyMessage(
            error,
            '엑셀을 만들지 못했어요. 다시 시도해 주세요'
          )
        );
      }
    } finally {
      running.current = false;

      if (alive.current) setPercent(null);
    }
  };

  const downloadPicked = async () => {
    if (blocked || running.current || picked.length === 0) return;

    running.current = true;
    setSaving(true);

    try {
      const withCostNow = await costReadable(showCost && canViewCost);

      if (!alive.current) return;

      saveStockWorkbook(stockSheetRows(picked, withCostNow), today());
    } catch (error) {
      if (alive.current) {
        toast.error(
          getServerDenyMessage(
            error,
            '엑셀을 만들지 못했어요. 다시 시도해 주세요'
          )
        );
      }
    } finally {
      running.current = false;

      if (alive.current) setSaving(false);
    }
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={blocked}>
        <button type="button" className={LIST_BUTTON} disabled={blocked}>
          <FileSpreadsheet className="size-4" />
          {busy
            ? `엑셀 만드는 중${percent === null ? '' : ` ${percent}%`}`
            : '엑셀다운로드 ▾'}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuItem
          disabled={blocked || picked.length === 0}
          onSelect={() => void downloadPicked()}
        >
          선택항목 다운로드
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={blocked}
          onSelect={() => void downloadAll()}
        >
          검색결과 전체 다운로드
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function BarcodePrintButton({ picked }: { picked: StockTarget[] }) {
  const [open, setOpen] = useState(false);

  const press = () => {
    if (picked.length === 0) {
      toast.error('먼저 인쇄할 상품을 선택해 주세요');

      return;
    }

    setOpen(true);
  };

  return (
    <>
      <button type="button" className={LIST_BUTTON} onClick={press}>
        <Printer className="size-4" />
        바코드 인쇄
      </button>
      <SkuLabelDialog
        skus={picked.map(({ sku }) => ({
          id: sku.skuId,
          code: sku.skuCode,
          name: sku.skuName,
          barcode: sku.barcodes[0] ?? null,
        }))}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
