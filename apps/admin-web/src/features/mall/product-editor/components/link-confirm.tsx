'use client';

import type { ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import type { EditorRow } from '../model/editor-row';
import type { NamedSku } from '../model/match-sku';

const SHOWN = 5;

type Props = {
  rows: EditorRow[];
  skus: ReadonlyMap<string, NamedSku>;
  backLabel: string;
  disabled?: boolean;
  children?: ReactNode;
  onLink: (skus: ReadonlyMap<string, NamedSku>) => void;
  onBack: () => void;
};

export function LinkConfirm({
  rows,
  skus,
  backLabel,
  disabled = false,
  children,
  onLink,
  onBack,
}: Props) {
  const lines = rows.flatMap((row) => {
    const sku = skus.get(row.key);

    return sku ? [{ key: row.key, label: row.label || '옵션 없음', sku }] : [];
  });

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="grid grid-cols-[minmax(0,2fr)_22px_minmax(0,3fr)] items-center gap-x-3 gap-y-2 rounded-md bg-gray-100 px-3.5 py-3">
        <span className="text-xs text-gray-500">옵션</span>
        <span />
        <span className="text-xs text-gray-500">창고 재고</span>
        {lines.slice(0, SHOWN).map(({ key, label, sku }) => (
          <div key={key} data-link className="contents font-semibold">
            <span className="break-words">{label}</span>
            <ArrowRight aria-hidden className="size-4 text-gray-600" />
            <span className="break-words">{sku.name}</span>
          </div>
        ))}
      </div>
      {lines.length > SHOWN && (
        <p className="text-gray-500">외 {lines.length - SHOWN}개</p>
      )}
      {children}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack}>
          {backLabel}
        </Button>
        <Button type="button" disabled={disabled} onClick={() => onLink(skus)}>
          {lines.length}개 연결하기
        </Button>
      </DialogFooter>
    </div>
  );
}
