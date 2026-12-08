'use client';

import { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronUp } from 'lucide-react';
import { toast } from 'sonner';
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
import { useSaveInteriorTourCategories } from '@/lib/services/products';
import type { InteriorTourCategoryDto } from '@/lib/types/dto/products';

type Row = {
  key: string;
  id?: string;
  name: string;
  tourCount: number;
};

type Props = {
  open: boolean;
  categories: InteriorTourCategoryDto[];
  onOpenChange: (open: boolean) => void;
};

function rowsFrom(categories: InteriorTourCategoryDto[]): Row[] {
  return categories.map((c) => ({ key: c.id, id: c.id, name: c.name, tourCount: c.tourCount }));
}

export function CategoriesDialog({ open, categories, onOpenChange }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[520px]">
        {open && <CategoriesForm categories={categories} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

export function CategoriesForm({
  categories,
  onClose,
  backLabel,
}: {
  categories: InteriorTourCategoryDto[];
  onClose: () => void;
  backLabel?: string;
}) {
  const saveMutation = useSaveInteriorTourCategories();
  const [rows, setRows] = useState<Row[]>(() => rowsFrom(categories));
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [seq, setSeq] = useState(0);
  const [knownIds] = useState(() => categories.map((c) => c.id));

  const clearError = () => setError('');

  const rename = (key: string, name: string) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, name } : r)));
    clearError();
  };

  const move = (index: number, to: number) => {
    setRows((prev) => {
      const next = prev.slice();
      const [picked] = next.splice(index, 1);
      next.splice(to, 0, picked);

      return next;
    });
  };

  const remove = (key: string) => {
    setRows((prev) => prev.filter((r) => r.key !== key));
  };

  const add = () => {
    const name = newName.trim();

    if (!name) {
      setError('업종 이름을 입력하세요.');

      return;
    }

    if (rows.some((r) => r.name.trim() === name)) {
      setError('이미 있는 업종입니다.');

      return;
    }

    setRows((prev) => [...prev, { key: `new-${seq}`, name, tourCount: 0 }]);
    setSeq((n) => n + 1);
    setNewName('');
    clearError();
  };

  const save = async () => {
    const items = rows.map((r) => ({ ...r, name: r.name.trim() }));

    if (items.some((r) => !r.name)) {
      setError('이름이 빈 업종이 있습니다.');

      return;
    }

    if (new Set(items.map((r) => r.name)).size !== items.length) {
      setError('같은 이름의 업종이 둘 있습니다.');

      return;
    }

    try {
      await saveMutation.mutateAsync({
        items: items.map((r) => ({ id: r.id, name: r.name })),
        knownIds,
      });
      toast.success('업종을 저장했습니다.');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '업종을 저장하지 못했습니다.');
    }
  };

  return (
    <>
      <DialogHeader className="shrink-0 border-b px-6 py-5">
        <DialogTitle className="flex items-center gap-1.5">
          {backLabel && (
            <button
              type="button"
              aria-label={backLabel}
              onClick={onClose}
              className="hover:bg-accent -ml-1.5 flex size-7 items-center justify-center rounded-md"
            >
              <ChevronLeft className="size-4" />
            </button>
          )}
          업종 관리
        </DialogTitle>
        <DialogDescription>
          스토어프론트 인테리어 목록 위 필터에 이 순서대로 보입니다.
        </DialogDescription>
      </DialogHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-6 py-4">
        {rows.map((row, index) => (
          <div key={row.key} className="flex items-center gap-2">
            <div className="flex flex-col">
              <button
                type="button"
                aria-label="위로"
                disabled={index === 0}
                onClick={() => move(index, index - 1)}
                className="text-muted-foreground flex h-4 w-6 items-center justify-center disabled:opacity-25"
              >
                <ChevronUp className="size-3" />
              </button>
              <button
                type="button"
                aria-label="아래로"
                disabled={index === rows.length - 1}
                onClick={() => move(index, index + 1)}
                className="text-muted-foreground flex h-4 w-6 items-center justify-center disabled:opacity-25"
              >
                <ChevronDown className="size-3" />
              </button>
            </div>
            <Input
              aria-label="업종 이름"
              value={row.name}
              onChange={(e) => rename(row.key, e.target.value)}
              aria-invalid={!row.name.trim()}
            />
            <span className="text-muted-foreground w-20 shrink-0 text-right text-xs">
              매장 {row.tourCount}곳
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={row.tourCount > 0}
              title={row.tourCount > 0 ? '매장이 있어 지울 수 없습니다' : undefined}
              onClick={() => remove(row.key)}
            >
              삭제
            </Button>
          </div>
        ))}

        {error && <p className="text-destructive text-xs">{error}</p>}

        <div className="mt-2 flex gap-2 border-t pt-3">
          <Input
            aria-label="새 업종 이름"
            placeholder="새 업종 이름 (예: 왁싱)"
            value={newName}
            onChange={(e) => {
              setNewName(e.target.value);
              clearError();
            }}
          />
          <Button type="button" variant="outline" onClick={add}>
            추가
          </Button>
        </div>

        <p className="text-muted-foreground mt-1 text-xs">
          매장이 있는 업종은 지울 수 없습니다. 매장을 다른 업종으로 옮긴 뒤 지워 주세요. 이름을
          바꾸면 그 업종의 매장에 모두 반영됩니다.
        </p>
      </div>

      <DialogFooter className="bg-background shrink-0 border-t px-6 py-4">
        <Button variant="outline" onClick={onClose} disabled={saveMutation.isPending}>
          취소
        </Button>
        <Button onClick={save} disabled={saveMutation.isPending}>
          {backLabel ? '저장하고 돌아가기' : '저장'}
        </Button>
      </DialogFooter>
    </>
  );
}
