'use client';

import { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { BlockedNote } from '@/components/auth/blocked-note';
import { Can } from '@/components/auth/can';
import { usePermissionReadOnly } from '@/components/auth/permission-read-only-context';
import { FormSelect } from '@/components/common/form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import { useCreateCategory } from '@/lib/services/products/mutations';
import { useCategoryTree } from '@/lib/services/products/queries';
import {
  matchesCategory,
  normalizeSearchTerm,
} from '@/lib/utils/category-tree';
import {
  flattenCategoryTree,
  type SelectableCategory,
} from '../../products-detail/components/general/basic-information-model';
import { toggleCategorySelection } from '../../products-detail/components/general/category-selection-model';
import type { SaveWith } from '../../use-report-work';
import { useHoldReopen } from '../lib/hold-reopen';
import { RequiredMark } from './editor-card';

const TOP_LEVEL = 'top';

export type CategoryChoice = { ids: string[]; primaryId: string | null };

type Props = {
  id: string;
  value: CategoryChoice;
  names: ReadonlyMap<string, string>;
  readOnly: boolean;
  saveWith: SaveWith;
  onChange: (change: (value: CategoryChoice) => CategoryChoice) => void;
};

function CategoryForm({
  initialName,
  categories,
  saveWith,
  onBack,
  onPick,
}: {
  initialName: string;
  categories: SelectableCategory[];
  saveWith: SaveWith;
  onBack: () => void;
  onPick: (id: string, name: string) => void;
}) {
  useHoldReopen();
  const { blockedReason } = usePermissionCheck();
  const reason = usePermissionReadOnly() ?? blockedReason(useCreateCategory);
  const create = useCreateCategory();
  const isCreating = useRef(false);
  const [isBusy, setIsBusy] = useState(false);
  const [name, setName] = useState(initialName);
  const [parent, setParent] = useState(TOP_LEVEL);
  const parentId = parent === TOP_LEVEL ? null : parent;

  async function submit() {
    const trimmed = name.trim();

    if (!trimmed || reason || isCreating.current) {
      return;
    }

    const existing = categories.find(
      (category) =>
        category.parentId === parentId &&
        normalizeSearchTerm(category.name) === normalizeSearchTerm(trimmed)
    );

    if (existing) {
      onPick(existing.id, existing.name);
      toast('이미 있는 카테고리예요. 그 카테고리를 골랐어요.');

      return;
    }

    isCreating.current = true;
    setIsBusy(true);

    try {
      const created = await saveWith(() =>
        create.mutateAsync({ name: trimmed, parentId })
      );
      onPick(created.id, trimmed);
      toast('카테고리를 만들고 골랐어요.');
    } catch (error) {
      toast.error(
        parseServerError(error, '카테고리를 만들지 못했어요.').message
      );
    } finally {
      isCreating.current = false;
      setIsBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="new-category-name" className="gap-0">
          카테고리 이름
          <RequiredMark />
        </Label>
        <Input
          id="new-category-name"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label>어디 아래에 둘까요?</Label>
        <FormSelect
          value={parent}
          onValueChange={setParent}
          options={[
            { value: TOP_LEVEL, label: '맨 위 카테고리로 만들기' },
            ...categories.map((category) => ({
              value: category.id,
              label: category.pathLabel,
            })),
          ]}
        />
      </div>
      <BlockedNote reason={reason} />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onBack}>
          뒤로
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!name.trim() || isBusy || reason !== null}
          onClick={() => void submit()}
        >
          {isBusy && <Spinner size="sm" />}
          만들고 고르기
        </Button>
      </div>
    </div>
  );
}

export function CategoryPicker({
  id,
  value,
  names,
  readOnly,
  saveWith,
  onChange,
}: Props) {
  const { data, isLoading, isError } = useCategoryTree({
    includeInactive: true,
  });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdNames, setCreatedNames] = useState<Record<string, string>>({});
  const categories = useMemo(
    () => flattenCategoryTree(data?.categories ?? []),
    [data?.categories]
  );
  const search = query.trim();
  const shown = categories.filter(
    (category) =>
      (category.isActive || value.ids.includes(category.id)) &&
      (!search || matchesCategory(category, category.pathSegments, search))
  );

  function labelOf(categoryId: string): string {
    return (
      categories.find((category) => category.id === categoryId)?.pathLabel ??
      createdNames[categoryId] ??
      names.get(categoryId) ??
      '이름을 불러오지 못한 카테고리'
    );
  }

  function toggled(current: CategoryChoice, categoryId: string) {
    const treeIds = categories.map((category) => category.id);
    const others = [...current.ids, categoryId].filter(
      (candidate) => !treeIds.includes(candidate)
    );
    const { selectedIds, primaryId } = toggleCategorySelection(
      { selectedIds: current.ids, primaryId: current.primaryId },
      categoryId,
      [...treeIds, ...new Set(others)]
    );

    return { ids: selectedIds, primaryId };
  }

  function toggle(categoryId: string) {
    onChange((current) => toggled(current, categoryId));
  }

  function pickCreated(categoryId: string, name: string) {
    setCreatedNames((current) => ({ ...current, [categoryId]: name }));

    onChange((current) =>
      current.ids.includes(categoryId) ? current : toggled(current, categoryId)
    );

    setCreating(false);
    setQuery('');
    setOpen(false);
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);

    if (!next) {
      setCreating(false);
      setQuery('');
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Label htmlFor={id} className="gap-0">
        카테고리
        <RequiredMark />
      </Label>

      {value.ids.length > 0 && (
        <ul className="flex w-full flex-col divide-y rounded-md border">
          {value.ids.map((categoryId) => (
            <li
              key={categoryId}
              className="flex items-center gap-2 px-3 py-1.5 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">
                {labelOf(categoryId)}
              </span>
              {value.ids.length > 1 &&
                (categoryId === value.primaryId ? (
                  <span className="text-xs font-bold text-gray-800">대표</span>
                ) : (
                  !readOnly && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        onChange((current) => ({
                          ...current,
                          primaryId: categoryId,
                        }))
                      }
                    >
                      대표로
                    </Button>
                  )
                ))}
              {!readOnly && (
                <button
                  type="button"
                  aria-label={`${labelOf(categoryId)} 빼기`}
                  className="cursor-pointer text-gray-500 hover:text-gray-900"
                  onClick={() => toggle(categoryId)}
                >
                  <X className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <Button id={id} type="button" variant="outline" disabled={readOnly}>
            고르거나 새로 만들기
            <ChevronDown className="size-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-96 p-0">
          {creating ? (
            <CategoryForm
              initialName={search}
              categories={categories}
              saveWith={saveWith}
              onBack={() => setCreating(false)}
              onPick={pickCreated}
            />
          ) : (
            <>
              <div className="border-b p-2">
                <Input
                  autoFocus
                  aria-label="카테고리 이름으로 찾기"
                  placeholder="카테고리 이름으로 찾기"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <ul className="max-h-64 overflow-y-auto p-1">
                {shown.map((category) => (
                  <li key={category.id}>
                    <button
                      type="button"
                      aria-pressed={value.ids.includes(category.id)}
                      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-gray-50"
                      onClick={() => toggle(category.id)}
                    >
                      <Check
                        className={
                          value.ids.includes(category.id)
                            ? 'size-4 shrink-0 text-[#1c84c6]'
                            : 'invisible size-4 shrink-0'
                        }
                      />
                      {category.pathLabel}
                    </button>
                  </li>
                ))}
              </ul>
              {shown.length === 0 && (
                <p className="px-3 pb-3 text-sm text-gray-500">
                  {isLoading && '카테고리를 불러오고 있어요.'}
                  {isError && '카테고리를 불러오지 못했어요.'}
                  {data && '찾는 카테고리가 없어요.'}
                </p>
              )}
              {data && (
                <Can run={useCreateCategory}>
                  <div className="border-t p-1">
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-sm font-medium text-[#1c84c6] hover:bg-gray-50"
                      onClick={() => setCreating(true)}
                    >
                      <Plus className="size-4 shrink-0" />
                      {search
                        ? `'${search}' 새로 만들기`
                        : '새 카테고리 만들기'}
                    </button>
                  </div>
                </Can>
              )}
            </>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
