'use client';

import { useEffect, useRef, useState } from 'react';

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
  onDraft: (draft: MemoDraft | null, expected?: MemoDraft) => void | boolean;
  recoveryMode?: boolean;
  canApplyResult?: () => boolean;
}) {
  const { draft: editing, onDraft: setEditing } = props;
  const queryClient = useQueryClient();
  const update = useUpdateSalesOrderMemo();
  const [message, setMessage] = useState('');
  const onDraftRef = useRef(setEditing);
  onDraftRef.current = setEditing;
  const sameAsSent =
    props.recoveryMode &&
    editing?.outcomeUnknown === true &&
    editing.sent === props.memo;
  const changed =
    editing !== null &&
    editing.base !== props.memo &&
    !sameAsSent &&
    (!props.recoveryMode || editing.text !== editing.base);

  useEffect(() => {
    if (
      !props.recoveryMode ||
      !editing ||
      editing.outcomeUnknown ||
      editing.text !== editing.base ||
      editing.base === props.memo
    ) {
      return;
    }

    onDraftRef.current({ text: props.memo, base: props.memo });
  }, [editing, props.memo, props.recoveryMode]);

  useEffect(() => {
    if (!sameAsSent) return;
    onDraftRef.current(null);
    setMessage('지금 메모가 쓰신 글과 같습니다. 더 할 일이 없습니다.');
  }, [sameAsSent]);

  useEffect(() => {
    if (
      !props.recoveryMode ||
      !editing?.outcomeUnknown ||
      props.memo === editing.base ||
      props.memo === editing.sent
    ) {
      return;
    }

    onDraftRef.current({ ...editing, outcomeUnknown: false });
    setMessage(
      '현재 메모와 쓰신 글이 다릅니다. 두 글을 확인한 뒤 다시 고쳐 주세요.'
    );
  }, [editing, props.memo, props.recoveryMode]);

  const save = () => {
    if (!editing) return;
    setMessage('');

    if (!props.recoveryMode) {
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
            const parsed = parseServerError(
              error,
              '메모를 저장하지 못했습니다.'
            );
            if (parsed.conflict) {
              void queryClient.invalidateQueries({
                queryKey: orderCsKeys.order(props.salesOrderId),
              });
            }
            toast.error(parsed.message);
          },
        }
      );
      return;
    }

    void (async () => {
      try {
        await update.mutateAsync({
          id: props.salesOrderId,
          memo: editing.text,
          expectedMemo: editing.base,
        });
        if (props.canApplyResult?.() === false) return;
        if (setEditing(null, editing) === false) return;

        if (props.recoveryMode) setMessage('메모를 저장했습니다.');
        toast.success('메모를 저장했습니다.');
        void queryClient.invalidateQueries({
          queryKey: orderCsKeys.order(props.salesOrderId),
        });
        void queryClient.invalidateQueries({
          queryKey: ['order-progress', 'orders'],
        });
      } catch (error) {
        if (props.canApplyResult?.() === false) return;
        const parsed = parseServerError(error, '메모를 저장하지 못했습니다.');
        const uncertain =
          props.recoveryMode &&
          ![400, 403, 404, 409].includes(parsed.status ?? -1);
        if (uncertain) {
          if (
            setEditing(
              { ...editing, outcomeUnknown: true, sent: editing.text },
              editing
            ) === false
          )
            return;
          setMessage(
            '저장 결과를 확인 중입니다. 지금 메모와 쓰신 글을 다시 비교해 주세요.'
          );
        } else if (props.recoveryMode) {
          setMessage(parsed.message);
        }

        if (parsed.conflict || uncertain) {
          void queryClient.invalidateQueries({
            queryKey: orderCsKeys.order(props.salesOrderId),
          });
        }
        if (!uncertain) toast.error(parsed.message);
      }
    })();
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
                          {editing?.outcomeUnknown
                            ? '저장 결과를 비교해 주세요. 현재 메모는 아래와 같습니다.'
                            : '다른 사람이 메모를 먼저 바꿨습니다. 현재 메모는 아래와 같습니다.'}
                        </span>
                      )}
                      {props.memo || (
                        <span className="text-[#666]">메모 없음</span>
                      )}
                    </p>
                    {editing === null && !isMaskedText(props.memo) && (
                      <Can
                        run={useUpdateSalesOrderMemo}
                        fallback={
                          props.recoveryMode ? (
                            <p role="alert" className="text-xs text-red-600">
                              메모를 고치려면 주문 수정과 고객 개인정보 보기
                              권한이 필요합니다. 권한 담당자에게 확인해 주세요.
                            </p>
                          ) : null
                        }
                      >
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
                      disabled={update.isPending || editing.outcomeUnknown}
                      onChange={(e) =>
                        setEditing({ ...editing, text: e.target.value })
                      }
                    />
                    <div className="flex flex-wrap gap-1">
                      {changed ? (
                        <button
                          type="button"
                          className={LIST_SMALL}
                          disabled={editing.outcomeUnknown}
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
                            update.isPending ||
                            editing.outcomeUnknown ||
                            editing.text === editing.base
                          }
                          onClick={save}
                        >
                          {update.isPending ? '저장 중…' : '저장'}
                        </button>
                      )}
                      <button
                        type="button"
                        className={LIST_SMALL}
                        disabled={update.isPending || editing.outcomeUnknown}
                        onClick={() => setEditing(null)}
                      >
                        그만두기
                      </button>
                      {editing.outcomeUnknown && (
                        <>
                          <button
                            type="button"
                            className={LIST_SMALL}
                            onClick={() =>
                              void queryClient.invalidateQueries({
                                queryKey: orderCsKeys.order(props.salesOrderId),
                              })
                            }
                          >
                            다시 읽어 확인
                          </button>
                          <button
                            type="button"
                            className={LIST_SMALL}
                            disabled={update.isPending}
                            onClick={save}
                          >
                            같은 글로 다시 확인
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
              {props.recoveryMode && message && (
                <p role="status" className="text-xs">
                  {message}
                </p>
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
