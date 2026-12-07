'use client';

import { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useSaveInteriorTourCategories } from '@/lib/services/products';
import type { InteriorTourCategoryDto } from '@/lib/types/dto/products';
import { cn } from '@/lib/utils';

type Props = {
  categories: InteriorTourCategoryDto[];
  value: string;
  invalid: boolean;
  onChange: (id: string) => void;
};

export function CategoryPicker({ categories, value, invalid, onChange }: Props) {
  const saveMutation = useSaveInteriorTourCategories();
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');

  const selected = categories.find((c) => c.id === value);

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
  };

  const add = async () => {
    const name = newName.trim();

    if (!name) {
      setError('업종 이름을 입력하세요.');

      return;
    }

    const existing = categories.find((c) => c.name === name);

    if (existing) {
      pick(existing.id);
      setNewName('');

      return;
    }

    try {
      const saved = await saveMutation.mutateAsync({
        items: [...categories.map((c) => ({ id: c.id, name: c.name })), { name }],
        knownIds: categories.map((c) => c.id),
      });
      const created = saved.find((c) => c.name === name);

      if (created) {
        pick(created.id);
      }

      setNewName('');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '업종을 추가하지 못했습니다.');
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-invalid={invalid}
          className="w-full justify-between font-normal"
        >
          <span className={cn(!selected && 'text-muted-foreground')}>
            {selected?.name ?? '업종을 고르세요'}
          </span>
          <ChevronDown className="text-muted-foreground size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-1">
        <div className="flex max-h-60 flex-col overflow-y-auto">
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => pick(c.id)}
              className={cn(
                'hover:bg-accent flex items-center gap-2 rounded-sm px-2.5 py-2 text-left text-sm',
                c.id === value && 'bg-accent font-semibold'
              )}
            >
              <span className="flex-1">{c.name}</span>
              <span className="text-muted-foreground text-xs font-normal">매장 {c.tourCount}</span>
              <Check className={cn('size-3.5', c.id !== value && 'invisible')} />
            </button>
          ))}
          {categories.length === 0 && (
            <p className="text-muted-foreground px-2.5 py-2 text-sm">아직 업종이 없습니다.</p>
          )}
        </div>

        <form
          className="mt-1 flex gap-1.5 border-t px-1.5 pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Input
            aria-label="새 업종 이름"
            placeholder="새 업종 이름 (예: 왁싱)"
            value={newName}
            className="h-8 text-sm"
            onChange={(e) => {
              setNewName(e.target.value);
              setError('');
            }}
          />
          <Button type="submit" size="sm" disabled={saveMutation.isPending}>
            추가
          </Button>
        </form>
        <p className={cn('px-1.5 pt-1.5 pb-1 text-xs', error ? 'text-destructive' : 'text-muted-foreground')}>
          {error || '추가하면 바로 이 매장의 업종으로 골라집니다'}
        </p>
      </PopoverContent>
    </Popover>
  );
}
