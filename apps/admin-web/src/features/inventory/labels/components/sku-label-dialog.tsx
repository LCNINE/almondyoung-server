'use client';

import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSkuLabelImages } from '@/lib/services/inventory';
import type { SkuLabelSize } from '@/lib/api/domains/inventory/labels.client';
import { copiesProblem, parseCopies } from '../lib/label-copies';
import { LabelActions, LabelResultView, useLabelResult } from './label-result';

export interface SkuLabelTarget {
  id: string;
  code: string;
  name: string;
  barcode: string | null;
}

const SIZES: { value: SkuLabelSize; text: string }[] = [
  { value: '30x10', text: '1×3' },
  { value: '50x30', text: '3×5' },
];

const SIZE_KEY = 'inventory.skuLabelSize';

function readSize(): SkuLabelSize {
  if (typeof window === 'undefined') return '50x30';
  return window.localStorage.getItem(SIZE_KEY) === '30x10' ? '30x10' : '50x30';
}

/**
 * 고른 SKU 의 바코드 라벨을 웹에서 찍는다(#1539). core 가 앱과 같은 라벨을 그림으로 그려 주고(미리보기),
 * 인쇄는 브라우저 인쇄 창 → 라벨 프린터 드라이버가 한다.
 */
export function SkuLabelDialog({
  skus,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  skus: SkuLabelTarget[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [size, setSize] = useState<SkuLabelSize>('50x30');
  const [rows, setRows] = useState<SkuLabelTarget[]>([]);
  const [copies, setCopies] = useState<Record<string, string>>({});
  const [bulk, setBulk] = useState('1');
  const make = useSkuLabelImages();
  const result = useLabelResult();

  useEffect(() => {
    if (!open) return;
    setSize(readSize());
    setRows(skus);
    setCopies(Object.fromEntries(skus.map((s) => [s.id, '1'])));
    result.reset();
    // 열 때 한 번만 — 열린 동안 표가 다시 그려져도 고친 장수를 지우지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const values = rows.map((r) => copies[r.id] ?? '');
  const problem = copiesProblem(values);
  const total = values.reduce((sum, v) => sum + (parseCopies(v) ?? 0), 0);

  const pickSize = (next: SkuLabelSize) => {
    setSize(next);
    window.localStorage.setItem(SIZE_KEY, next);
    result.reset();
  };
  const setOne = (id: string, value: string) => {
    setCopies((prev) => ({ ...prev, [id]: value }));
    result.reset();
  };
  const applyBulk = () => {
    setCopies(Object.fromEntries(rows.map((r) => [r.id, bulk])));
    result.reset();
  };
  const remove = (id: string) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
    result.reset();
  };

  const preview = () => {
    if (problem) return;
    void result.load(() =>
      make.mutateAsync({
        size,
        items: rows.map((r) => ({ skuId: r.id, copies: parseCopies(copies[r.id] ?? '') ?? 1 })),
      }),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>라벨 출력</DialogTitle>
          <DialogDescription>
            고른 SKU 의 대표 바코드 라벨을 찍습니다. 미리보기로 라벨을 확인한 뒤 인쇄 창에서 라벨 프린터를 고르세요.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="라벨 크기">
            {SIZES.map((s) => (
              <Button
                key={s.value}
                type="button"
                size="sm"
                variant={size === s.value ? 'default' : 'outline'}
                aria-pressed={size === s.value}
                onClick={() => pickSize(s.value)}
              >
                {s.text}
              </Button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-1">
            <label htmlFor="sku-label-bulk" className="text-sm text-muted-foreground">
              모두
            </label>
            <Input
              id="sku-label-bulk"
              type="number"
              min={1}
              inputMode="numeric"
              className="w-20"
              value={bulk}
              onChange={(e) => setBulk(e.target.value)}
            />
            <span className="text-sm text-muted-foreground">장</span>
            <Button type="button" size="sm" variant="outline" onClick={applyBulk} disabled={!parseCopies(bulk)}>
              적용
            </Button>
          </div>
        </div>

        <ul className="min-w-0 divide-y rounded-md border">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{r.name}</p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {r.code} · {r.barcode ?? '바코드 없음'}
                </p>
              </div>
              <Input
                type="number"
                min={1}
                inputMode="numeric"
                aria-label={`${r.name} 장수`}
                className="w-20"
                value={copies[r.id] ?? ''}
                onChange={(e) => setOne(r.id, e.target.value)}
              />
              <span className="text-sm text-muted-foreground">장</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => remove(r.id)}>
                빼기
              </Button>
            </li>
          ))}
        </ul>

        <p className="text-sm">
          총 <strong>{total}</strong>장
          {problem ? <span className="ml-2 text-destructive">{problem}</span> : null}
        </p>

        <LabelResultView
          result={result}
          context={size === '30x10' ? 'sku-30x10' : 'sku-50x30'}
          nameOf={(ref, code) => rows.find((r) => r.id === ref)?.name ?? code ?? ref}
        />

        <DialogFooter>
          <LabelActions
            result={result}
            onClose={() => onOpenChange(false)}
            onPreview={preview}
            previewDisabled={!!problem}
            previewPending={make.isPending}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
