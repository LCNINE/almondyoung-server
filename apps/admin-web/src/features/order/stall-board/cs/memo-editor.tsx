'use client';

import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { Can } from '@/components/auth/can';
import {
  CS_FORM_TABLE,
  CS_TEXTAREA,
  LIST_SMALL,
  LIST_SMALL_PRIMARY,
} from '@/components/common/list-styles';
import { isMaskedText } from '@/lib/api/domains/orders/order-cs.shape';
import { parseServerError } from '@/lib/api/server-error';
import { useUpdateSalesOrderMemo } from '@/lib/services/orders/mutations';
import { orderCsKeys } from '@/lib/services/orders/order-cs';
import { cn } from '@/lib/utils/ui';
import type { MemoDraft } from './cs-drafts';

/** 주문 메모. 고치기 시작할 때 본 메모를 함께 보내, 그 사이 남이 바꿨으면 덮어쓰지 않는다. */
export function MemoEditor(props: {
  salesOrderId: string;
  memo: string;
  draft: MemoDraft | null;
  onDraft: (draft: MemoDraft | null) => void;
}) {
  const { draft: editing, onDraft: setEditing } = props;
  const queryClient = useQueryClient();
  const update = useUpdateSalesOrderMemo();
  const changed = editing !== null && editing.base !== props.memo;

  const save = () => {
    if (!editing) return;
    update.mutate(
      {
        id: props.salesOrderId,
        memo: editing.text,
        expectedMemo: editing.base,
      },
      {
        onSuccess: () => {
          setEditing(null);
          toast.success('메모를 저장했습니다.');
          void queryClient.invalidateQueries({
            queryKey: orderCsKeys.order(props.salesOrderId),
          });
          void queryClient.invalidateQueries({
            queryKey: ['order-progress', 'orders'],
          });
        },
        onError: (error) => {
          const parsed = parseServerError(error, '메모를 저장하지 못했습니다.');
          // 적던 글은 두고 바뀐 메모만 다시 읽는다
          if (parsed.conflict)
            void queryClient.invalidateQueries({
              queryKey: orderCsKeys.order(props.salesOrderId),
            });
          toast.error(parsed.message);
        },
      }
    );
  };

  return (
    <section aria-label="주문 메모">
      <table className={cn(CS_FORM_TABLE, 'border-t-0')}>
        <tbody>
          <tr>
            <th scope="row">주문 메모</th>
            <td>
              <div className="flex flex-col gap-1.5">
                {(editing === null || changed) && (
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                      {changed && (
                        <span className="block text-[12px] font-bold text-red-600">
                          다른 사람이 메모를 먼저 바꿨습니다. 현재 메모는 아래와
                          같습니다.
                        </span>
                      )}
                      {props.memo || (
                        <span className="text-[#666]">메모 없음</span>
                      )}
                    </p>
                    {editing === null && !isMaskedText(props.memo) && (
                      <Can run={useUpdateSalesOrderMemo}>
                        <button
                          type="button"
                          className={LIST_SMALL}
                          onClick={() =>
                            setEditing({ text: props.memo, base: props.memo })
                          }
                        >
                          {props.memo ? '고치기' : '적기'}
                        </button>
                      </Can>
                    )}
                  </div>
                )}
                {editing && (
                  <>
                    <textarea
                      aria-label="메모 내용"
                      rows={3}
                      className={CS_TEXTAREA}
                      value={editing.text}
                      disabled={update.isPending}
                      onChange={(e) =>
                        setEditing({ ...editing, text: e.target.value })
                      }
                    />
                    <div className="flex flex-wrap gap-1">
                      {changed ? (
                        <button
                          type="button"
                          className={LIST_SMALL}
                          onClick={() =>
                            setEditing({
                              text: [props.memo, editing.text]
                                .filter(Boolean)
                                .join('\n'),
                              base: props.memo,
                            })
                          }
                        >
                          바뀐 메모 뒤에 내 글 붙이기
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={LIST_SMALL_PRIMARY}
                          disabled={
                            update.isPending || editing.text === editing.base
                          }
                          onClick={save}
                        >
                          {update.isPending ? '저장 중…' : '저장'}
                        </button>
                      )}
                      <button
                        type="button"
                        className={LIST_SMALL}
                        disabled={update.isPending}
                        onClick={() => setEditing(null)}
                      >
                        그만두기
                      </button>
                    </div>
                  </>
                )}
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
