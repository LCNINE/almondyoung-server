'use client';

import { useEffect, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Can } from '@/components/auth/can';
import { PermissionReadOnly } from '@/components/auth/permission-read-only';
import { useDebounced } from '@/hooks/use-debounced';
import type { DictionaryEntry, DictionaryEntryKind } from '@/lib/api/domains/search';
import {
  useCreateDictionaryEntry,
  useDeleteDictionaryEntry,
  useDictionaryEntries,
  useDictionaryPreview,
  useUpdateDictionaryEntry,
} from '@/lib/services/search';
import { cn } from '@/lib/utils/ui';
import { toLocalDateString } from '@/lib/utils/date';
import { ChartCard } from '@/features/statistics/components/widgets';
import { emptyEntryForm, entryFormError, formFromEntry, previewTermsOf, toEntryInput } from '../dictionary/entry-form';
import type { EntryFormValue } from '../dictionary/entry-form';

export type DictionaryPrefill = { sourceTerm: string; term?: string };

const PREVIEW_DELAY_MS = 400;
const KIND_LABELS: Record<DictionaryEntryKind, string> = { one_way: '한쪽 방향', group: '같은 말 묶음' };
const INPUT_CLASS = 'rounded border border-gray-200 bg-white px-2 py-1.5 text-xs';

const errorText = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : '저장에 실패했습니다. 다시 시도해주세요.';

export function DictionaryPanel({
  prefill,
  onPrefillUsed,
}: {
  prefill: DictionaryPrefill | null;
  onPrefillUsed: () => void;
}) {
  const entries = useDictionaryEntries();
  const create = useCreateDictionaryEntry();
  const update = useUpdateDictionaryEntry();
  const remove = useDeleteDictionaryEntry();

  const [form, setForm] = useState<EntryFormValue>(() => emptyEntryForm());
  const [editingId, setEditingId] = useState<string | null>(null);

  // 0건 검색어에서 넘어온 값은 한 번만 채운다 — 부모가 곧 비우므로 이후 입력을 덮지 않는다
  useEffect(() => {
    if (!prefill) return;
    setForm(emptyEntryForm(prefill));
    setEditingId(null);
    onPrefillUsed();
  }, [prefill, onPrefillUsed]);

  const previewTerms = previewTermsOf(form);
  const debouncedTerms = useDebounced(previewTerms.join('\n'), PREVIEW_DELAY_MS);
  const preview = useDictionaryPreview(debouncedTerms ? debouncedTerms.split('\n') : [], previewTerms.length > 0);

  const formError = entryFormError(form);
  const isEditing = editingId !== null;
  const mutation = isEditing ? update : create;
  const isPending = create.isPending || update.isPending;

  const reset = () => {
    setForm(emptyEntryForm());
    setEditingId(null);
    create.reset();
    update.reset();
  };

  const submit = () => {
    if (formError) return;
    const input = toEntryInput(form);
    if (editingId) {
      update.mutate({ id: editingId, input }, { onSuccess: reset });
    } else {
      create.mutate(input, { onSuccess: reset });
    }
  };

  const startEdit = (entry: DictionaryEntry) => {
    setForm(formFromEntry(entry));
    setEditingId(entry.id);
  };

  const rows = (entries.data ?? []).filter((entry) => entry.status === 'active');

  return (
    <ChartCard title="사전" isLoading={entries.isLoading} isEmpty={false}>
      <div className="space-y-3">
        <PermissionReadOnly run={useCreateDictionaryEntry}>
          <div className="space-y-2 rounded-md border border-gray-200 bg-gray-50 p-3">
            <div className="flex flex-wrap items-end gap-2 text-xs">
              <div className="flex gap-1.5">
                {(Object.keys(KIND_LABELS) as DictionaryEntryKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={form.kind === kind}
                    disabled={isEditing && form.kind !== kind}
                    onClick={() => setForm({ ...form, kind })}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-40',
                      form.kind === kind
                        ? 'border-gray-800 bg-gray-800 text-white'
                        : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300',
                    )}
                  >
                    {KIND_LABELS[kind]}
                  </button>
                ))}
              </div>
              {form.kind === 'one_way' ? (
                <label className="flex flex-col gap-1">
                  <span className="text-gray-500">손님 말</span>
                  <input
                    type="text"
                    value={form.sourceTerm}
                    onChange={(event) => setForm({ ...form, sourceTerm: event.target.value })}
                    className={cn(INPUT_CLASS, 'w-40')}
                  />
                </label>
              ) : null}
              <label className="flex min-w-48 flex-1 flex-col gap-1">
                <span className="text-gray-500">찾을 말</span>
                <input
                  type="text"
                  value={form.termsText}
                  onChange={(event) => setForm({ ...form, termsText: event.target.value })}
                  placeholder="쉼표로 여러 개"
                  className={INPUT_CLASS}
                />
              </label>
              <label className="flex min-w-48 flex-1 flex-col gap-1">
                <span className="text-gray-500">메모</span>
                <input
                  type="text"
                  value={form.memo}
                  onChange={(event) => setForm({ ...form, memo: event.target.value })}
                  className={INPUT_CLASS}
                />
              </label>
              <Can run={useCreateDictionaryEntry}>
                <button
                  type="button"
                  onClick={submit}
                  disabled={isPending || formError !== null}
                  className="rounded bg-gray-800 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                >
                  {isEditing ? '수정' : '등록'}
                </button>
              </Can>
              {isEditing ? (
                <button
                  type="button"
                  onClick={reset}
                  className="rounded border border-gray-200 px-3 py-1.5 text-xs text-gray-600"
                >
                  취소
                </button>
              ) : null}
            </div>
            {formError ? <p className="text-xs text-red-500">{formError}</p> : null}
            {mutation.isError ? <p className="text-xs text-red-500">{errorText(mutation.error)}</p> : null}
            {previewTerms.length > 0 && preview.isError ? (
              <p className="text-xs text-red-500">미리보기를 불러오지 못했습니다</p>
            ) : null}
            {previewTerms.length > 0 && !preview.isError && preview.data ? (
              <ul className="space-y-0.5 text-xs text-gray-700">
                {preview.data.map((row) => (
                  <li key={row.term}>
                    <span className="font-medium">{row.term}</span>{' '}
                    <span className={cn('tabular-nums', row.count === 0 && 'text-red-600')}>{row.count}건</span>
                    {row.names.length > 0 ? <span className="text-gray-500"> · {row.names.join(', ')}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </PermissionReadOnly>

        {entries.isError ? (
          <p className="py-6 text-center text-xs text-red-500">사전을 불러오지 못했습니다.</p>
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-xs text-gray-400">등록된 항목이 없습니다</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-gray-500">
                  <th className="py-1.5 text-left">손님 말</th>
                  <th className="py-1.5 text-left">찾을 말</th>
                  <th className="py-1.5 text-left">메모</th>
                  <th className="py-1.5 text-left">수정일</th>
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody>
                {rows.map((entry) => (
                  <tr key={entry.id} className="border-b last:border-0">
                    <td className="py-1.5">{entry.kind === 'one_way' ? entry.sourceTerm : ''}</td>
                    <td className="py-1.5">{entry.terms.join(entry.kind === 'group' ? ' = ' : ', ')}</td>
                    <td className="py-1.5 text-gray-600">{entry.memo ?? ''}</td>
                    <td className="py-1.5 tabular-nums text-gray-500">{toLocalDateString(new Date(entry.updatedAt))}</td>
                    <td className="py-1.5 text-right">
                      <div className="flex justify-end gap-2">
                        <Can run={useUpdateDictionaryEntry}>
                          <button type="button" onClick={() => startEdit(entry)} className="text-gray-700 hover:underline">
                            수정
                          </button>
                        </Can>
                        <Can run={useDeleteDictionaryEntry}>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <button type="button" disabled={remove.isPending} className="text-red-600 hover:underline">
                                삭제
                              </button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>삭제</AlertDialogTitle>
                                <AlertDialogDescription>
                                  {entry.kind === 'one_way' ? `${entry.sourceTerm} → ` : ''}
                                  {entry.terms.join(entry.kind === 'group' ? ' = ' : ', ')}
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>취소</AlertDialogCancel>
                                <AlertDialogAction onClick={() =>
                                  remove.mutate(entry.id, {
                                    onSuccess: () => {
                                      if (entry.id === editingId) reset();
                                    },
                                  })
                                }>삭제</AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </Can>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {remove.isError ? <p className="text-xs text-red-500">{errorText(remove.error)}</p> : null}
      </div>
    </ChartCard>
  );
}
