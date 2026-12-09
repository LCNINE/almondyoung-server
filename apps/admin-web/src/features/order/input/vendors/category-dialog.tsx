'use client';

import { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  LIST_BUTTON,
  LIST_INPUT,
  LIST_SMALL,
  LIST_SMALL_DANGER,
  LIST_SMALL_PRIMARY,
  LIST_TABLE,
} from '@/components/common/list-styles';
import {
  ListDialog,
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import type { ManualOrderVendorCategory } from '@/lib/api/domains/orders/order-inputs.client';
import { getServerDenyMessage } from '@/lib/api/server-error';
import {
  useManualOrderVendorCategories,
  useRemoveManualOrderVendorCategory,
  useSaveManualOrderVendorCategory,
} from '@/lib/services/orders/order-inputs';
import { cn } from '@/lib/utils/ui';
import { LoadFailed } from '../input-ui';
import { describeSaveError } from '../lib/manual-order';

const schema = z.object({
  name: z
    .string()
    .trim()
    .min(1, '판매처 분류명을 입력해 주세요.')
    .max(50, '50자까지 적을 수 있습니다.'),
});

/** 판매처 분류 관리 */
export function CategoryDialog({ onClose }: { onClose: () => void }) {
  const categories = useManualOrderVendorCategories();
  const remove = useRemoveManualOrderVendorCategory();
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

  const askRemove = async ({
    id,
    name,
    vendorCount,
  }: ManualOrderVendorCategory) => {
    const question =
      vendorCount > 0
        ? `${name} 분류를 삭제합니다. 판매처 ${vendorCount}개는 미분류가 됩니다. 계속할까요?`
        : `${name} 분류를 삭제합니다. 계속할까요?`;

    if (!window.confirm(question)) {
      return;
    }

    setProblem('');

    try {
      await remove.mutateAsync(id);
    } catch (error) {
      setProblem(getServerDenyMessage(error, '분류를 삭제하지 못했습니다.'));
    }
  };

  return (
    <ListDialog
      title="판매처 분류 관리"
      className="sm:max-w-[560px]"
      locked={remove.isPending}
      onClose={onClose}
      footer={
        <button type="button" className={LIST_BUTTON} onClick={onClose}>
          닫기
        </button>
      }
    >
      <Notice tone="info">
        <NoticeLine>판매처를 묶을 분류를 만듭니다.</NoticeLine>
        <NoticeLine>
          분류를 정하면 주문입력에서 분류별로 볼 수 있습니다.
        </NoticeLine>
      </Notice>
      <NameForm id={null} initial="" submitLabel="추가" />
      {problem && (
        <p role="alert" className="pb-2 text-[#b3261e]">
          {problem}
        </p>
      )}
      {categories.isError && (
        <LoadFailed
          message="분류를 불러오지 못했습니다."
          onRetry={() => void categories.refetch()}
        />
      )}
      <table className={LIST_TABLE}>
        <thead>
          <tr>
            <th>분류명</th>
            <th className="w-[110px]">판매처 등록수</th>
            <th className="w-[80px]">삭제</th>
          </tr>
        </thead>
        <tbody>
          {categories.data?.map((category) => (
            <tr key={category.id}>
              <td>
                {editing === category.id ? (
                  <NameForm
                    id={category.id}
                    initial={category.name}
                    submitLabel="수정"
                    onDone={() => setEditing(null)}
                  />
                ) : (
                  <span className="flex items-center gap-1.5">
                    {category.name}
                    <button
                      type="button"
                      aria-label={`${category.name} 이름 수정`}
                      className="p-1 text-[#666] hover:text-[#00427a]"
                      onClick={() => setEditing(category.id)}
                    >
                      <Pencil className="size-3.5" />
                    </button>
                  </span>
                )}
              </td>
              <td className="text-center">{category.vendorCount}개</td>
              <td className="text-center">
                <button
                  type="button"
                  aria-label={`${category.name} 삭제`}
                  className={LIST_SMALL_DANGER}
                  disabled={remove.isPending}
                  onClick={() => void askRemove(category)}
                >
                  삭제
                </button>
              </td>
            </tr>
          ))}
          {categories.data?.length === 0 && (
            <tr>
              <td colSpan={3} className="py-6 text-center">
                등록된 분류가 없습니다.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </ListDialog>
  );
}

function NameForm({
  id,
  initial,
  submitLabel,
  onDone,
}: {
  id: string | null;
  initial: string;
  submitLabel: string;
  /** 있으면 취소 단추를 보인다 */
  onDone?: () => void;
}) {
  const save = useSaveManualOrderVendorCategory();
  const { register, handleSubmit, reset, setError, formState } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { name: initial },
  });
  const message = formState.errors.name?.message;
  const inputId = `category-name-${id ?? 'new'}`;

  const submit = handleSubmit(async ({ name }) => {
    try {
      await save.mutateAsync({ id, name });
      reset({ name: '' });
      onDone?.();
    } catch (error) {
      const { kind, message: reason } = describeSaveError(error);

      setError(
        'name',
        {
          message:
            kind === 'duplicate'
              ? reason
              : getServerDenyMessage(error, '분류를 저장하지 못했습니다.'),
        },
        { shouldFocus: true }
      );
    }
  });

  return (
    <form
      noValidate
      className={cn(!onDone && 'py-3')}
      onSubmit={(e) => void submit(e)}
    >
      <div className="flex items-center gap-1">
        <label
          htmlFor={inputId}
          className={cn('shrink-0 pr-2', onDone && 'sr-only')}
        >
          판매처 분류명
        </label>
        <input
          {...register('name')}
          id={inputId}
          maxLength={50}
          autoFocus={onDone !== undefined}
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? `${inputId}-error` : undefined}
          className={cn(
            LIST_INPUT,
            'min-w-0 flex-1',
            message && 'border-[#b3261e]'
          )}
        />
        <button
          type="submit"
          className={LIST_SMALL_PRIMARY}
          disabled={save.isPending}
        >
          {submitLabel}
        </button>
        {onDone && (
          <button
            type="button"
            className={LIST_SMALL}
            disabled={save.isPending}
            onClick={onDone}
          >
            취소
          </button>
        )}
      </div>
      {message && (
        <p
          id={`${inputId}-error`}
          role="alert"
          className="pt-1 text-[11px] text-[#b3261e]"
        >
          {message}
        </p>
      )}
    </form>
  );
}
