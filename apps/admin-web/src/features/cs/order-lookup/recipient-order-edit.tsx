'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { orders } from '@/lib/api/domains';
import type {
  RecipientAddressInput,
  RecipientEditApplyCommand,
  RecipientEditPreviewResponse,
  RecipientOrderEdit,
} from '@/lib/api/domains/orders/order-edit.client';
import {
  useApplyRecipientOrderEdit,
  usePreviewRecipientOrderEdit,
} from '@/lib/services/orders/order-edit';
import { orderCsKeys } from '@/lib/services/orders/order-cs';
import { orderQueryKeys } from '@/lib/services/orders/query-keys';
import {
  applyRequestOf,
  classifyRecipientEditFailure,
  recipientEditOf,
} from './recipient-order-edit.model';

type AddressKey = keyof RecipientAddressInput;

const ADDRESS_FIELDS: Array<{ key: AddressKey; label: string }> = [
  { key: 'recipientName', label: '받는 분' },
  { key: 'phone', label: '연락처' },
  { key: 'postalCode', label: '우편번호' },
  { key: 'roadAddress', label: '도로명 주소' },
  { key: 'detailAddress', label: '상세 주소' },
  { key: 'deliveryNote', label: '배송 메모 (비우면 기존 메모 삭제)' },
];

const blankAddress = (): RecipientAddressInput => ({
  recipientName: '',
  phone: '',
  postalCode: '',
  roadAddress: '',
  detailAddress: '',
  deliveryNote: '',
});

type Previewed = {
  edit: RecipientOrderEdit;
  result: RecipientEditPreviewResponse;
};

export function RecipientOrderEditPanel({
  salesOrderId,
  fulfillmentOrderId,
  onClose,
}: {
  salesOrderId: string;
  fulfillmentOrderId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const previewMutation = usePreviewRecipientOrderEdit();
  const applyMutation = useApplyRecipientOrderEdit();
  const inFlightRef = useRef(false);
  const commandRef = useRef<RecipientEditApplyCommand | null>(null);
  const [mode, setMode] = useState<'address' | 'password'>('address');
  const [address, setAddress] = useState<RecipientAddressInput>(blankAddress);
  const [entrancePassword, setEntrancePassword] = useState('');
  const [reason, setReason] = useState('');
  const [previewed, setPreviewed] = useState<Previewed | null>(null);
  const [pendingCommand, setPendingCommand] =
    useState<RecipientEditApplyCommand | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = previewMutation.isPending || applyMutation.isPending;

  useEffect(() => {
    if (!pendingCommand) return;

    // 새로고침·창 닫기만 막는다. SPA 안의 다른 경로 이동은 막을 수 없으므로 화면에도 안내한다.
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', warnBeforeUnload);
    return () => window.removeEventListener('beforeunload', warnBeforeUnload);
  }, [pendingCommand]);

  const clearPreview = () => {
    setPreviewed(null);
    setNotice(null);
  };

  const refreshState = async (amendmentId?: string): Promise<boolean> => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: orderCsKeys.order(salesOrderId),
      }),
      queryClient.invalidateQueries({
        queryKey: orderCsKeys.context(salesOrderId),
      }),
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.orderAmendments(salesOrderId),
      }),
      queryClient.invalidateQueries({
        queryKey: orderQueryKeys.fulfillmentShipments(fulfillmentOrderId),
      }),
    ]);

    const [amendments] = await Promise.all([
      orders.amendments.listForOrder(salesOrderId),
      orders.fulfillmentOrder.getShipments(fulfillmentOrderId),
    ]);

    return amendmentId
      ? amendments.some((row) => row.id === amendmentId)
      : false;
  };

  const preview = async () => {
    const edit = recipientEditOf({ mode, address, entrancePassword });
    if (!edit) {
      setNotice(
        '새 배송지의 필수 칸을 모두 채우거나 새 공동현관 비밀번호를 입력해 주세요.'
      );
      return;
    }

    setNotice(null);
    setPreviewed(null);

    try {
      const result = await previewMutation.mutateAsync({ salesOrderId, edit });
      setPreviewed({ edit, result });
    } catch {
      setNotice(
        '미리보기를 가져오지 못했습니다. 주문과 상자 상태를 확인한 뒤 다시 시도해 주세요.'
      );
    }
  };

  const apply = async (command: RecipientEditApplyCommand) => {
    if (inFlightRef.current) return;

    inFlightRef.current = true;
    commandRef.current = command;
    setPendingCommand(command);
    setNotice(null);

    try {
      const result = await applyMutation.mutateAsync(command);
      commandRef.current = null;
      setPendingCommand(null);
      setPreviewed(null);
      setAddress(blankAddress());
      setEntrancePassword('');
      setReason('');

      try {
        const confirmed = await refreshState(result.amendmentId);
        setNotice(
          confirmed
            ? '정정 기록과 출고 상자를 다시 확인했습니다. 상자 상세에서 배송지를 확인해 주세요.'
            : '적용 응답을 받았지만 정정 기록의 재조회가 끝나지 않았습니다. 상자 상세에서 확인해 주세요.'
        );
      } catch {
        setNotice(
          '적용 응답을 받았지만 출고 상태를 다시 읽지 못했습니다. 상자 상세에서 확인해 주세요.'
        );
      }
    } catch (error) {
      const failure = classifyRecipientEditFailure(error);

      if (failure === 'uncertain') {
        setNotice(
          '적용 응답을 확인하지 못했습니다. 새 요청을 만들지 말고 같은 요청으로 결과를 확인해 주세요.'
        );
        return;
      }

      commandRef.current = null;
      setPendingCommand(null);
      setPreviewed(null);

      const failureNotice =
        failure === 'stale'
          ? '미리 본 뒤 주문이나 상자가 바뀌었습니다. 최신 상태를 조회하고 다시 미리 보세요.'
          : failure === 'in_progress'
            ? '같은 주문을 다른 작업자가 편집 중입니다. 잠시 뒤 상태를 조회하고 다시 미리 보세요.'
            : failure === 'mismatch'
              ? '이 요청 키가 다른 내용에 쓰였습니다. 적용을 멈추고 주문과 정정 기록을 확인해 주세요.'
              : failure === 'refused'
                ? '현재 상태에서는 적용할 수 없습니다. 주문과 상자를 다시 조회한 뒤 미리 보세요.'
                : '적용하지 못했습니다. 권한과 주문 상태를 확인한 뒤 다시 미리 보세요.';

      setNotice(failureNotice);

      try {
        await refreshState();
      } catch {
        setNotice(`${failureNotice} 최신 출고 상태는 다시 읽지 못했습니다.`);
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  const submit = () => {
    if (!previewed || commandRef.current) return;

    const data = applyRequestOf(
      salesOrderId,
      previewed.edit,
      previewed.result,
      reason
    );
    if (!data) {
      setNotice(
        '적용하려면 허용된 미리보기와 개인정보를 포함하지 않은 작업 사유가 필요합니다.'
      );
      return;
    }

    void apply({
      data,
      idempotencyKey: crypto.randomUUID(),
      fulfillmentOrderId,
    });
  };

  const checkUnknown = async () => {
    try {
      await refreshState();
      setNotice(
        '최신 정정 기록과 상자를 조회했습니다. 적용 여부가 불분명하면 같은 요청으로 다시 확인해 주세요.'
      );
    } catch {
      setNotice(
        '최신 상태를 읽지 못했습니다. 같은 요청을 유지하고 다시 확인해 주세요.'
      );
    }
  };

  return (
    <section
      aria-label="배송지 변경"
      className="mt-3 space-y-3 rounded-md border border-gray-200 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">배송지 바꾸기</h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || pendingCommand !== null}
          onClick={onClose}
        >
          닫기
        </Button>
      </div>

      <p className="text-xs text-gray-600">
        작성 중인 상자에 적용합니다. 판매주문에 저장된 원래 주소는 바뀌지
        않습니다. 여러 상자나 다른 주문에 미치는 영향은 미리보기에서 확인하세요.
      </p>

      {pendingCommand && (
        <p role="alert" className="text-xs text-amber-800">
          적용 결과를 확인할 때까지 이 화면을 떠나지 마세요. 다른 화면으로
          이동하면 같은 요청 키를 복구할 수 없습니다.
        </p>
      )}

      <div className="flex gap-3 text-sm">
        <label className="flex items-center gap-1">
          <input
            type="radio"
            checked={mode === 'address'}
            disabled={busy || pendingCommand !== null}
            onChange={() => {
              setMode('address');
              clearPreview();
            }}
          />
          새 배송지
        </label>
        <label className="flex items-center gap-1">
          <input
            type="radio"
            checked={mode === 'password'}
            disabled={busy || pendingCommand !== null}
            onChange={() => {
              setMode('password');
              clearPreview();
            }}
          />
          공동현관 비밀번호만
        </label>
      </div>

      {mode === 'address' && (
        <div className="grid gap-2 md:grid-cols-2">
          {ADDRESS_FIELDS.map(({ key, label }) => (
            <label key={key} className="flex flex-col gap-1 text-xs">
              {label}
              <Input
                aria-label={label}
                autoComplete="off"
                value={address[key] ?? ''}
                disabled={busy || pendingCommand !== null}
                onChange={(event) => {
                  setAddress((current) => ({
                    ...current,
                    [key]: event.target.value,
                  }));
                  clearPreview();
                }}
              />
            </label>
          ))}
        </div>
      )}

      <label className="flex flex-col gap-1 text-xs">
        공동현관 비밀번호 {mode === 'address' ? '(선택, 비우면 유지)' : ''}
        <Input
          type="password"
          aria-label="새 공동현관 비밀번호"
          autoComplete="off"
          value={entrancePassword}
          disabled={busy || pendingCommand !== null}
          onChange={(event) => {
            setEntrancePassword(event.target.value);
            clearPreview();
          }}
        />
      </label>

      <Button
        type="button"
        variant="outline"
        disabled={busy || pendingCommand !== null}
        onClick={() => void preview()}
      >
        {previewMutation.isPending ? '미리 보는 중…' : '변경 미리보기'}
      </Button>

      {previewed && (
        <div className="space-y-2 rounded-md border border-gray-200 p-2 text-sm">
          {previewed.result.allowed ? (
            <p>현재 상태에서 적용할 수 있습니다. 아래 영향을 확인하세요.</p>
          ) : (
            <p role="alert">
              {previewed.result.refusal?.message ??
                '현재 상태에서는 적용할 수 없습니다.'}
            </p>
          )}
          <ul className="list-inside list-disc space-y-1">
            {previewed.result.effects.map((effect, index) => (
              <li key={index}>{effect.text}</li>
            ))}
          </ul>
          {previewed.result.allowed && (
            <>
              <label className="flex flex-col gap-1 text-xs">
                작업 사유 (필수, 개인정보를 쓰지 마세요)
                <Input
                  aria-label="작업 사유"
                  autoComplete="off"
                  maxLength={480}
                  value={reason}
                  disabled={busy}
                  onChange={(event) => setReason(event.target.value)}
                />
              </label>
              <Button
                type="button"
                disabled={busy || !reason.trim()}
                onClick={submit}
              >
                {applyMutation.isPending ? '적용 중…' : '영향 확인 후 적용'}
              </Button>
            </>
          )}
        </div>
      )}

      {pendingCommand && !busy && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void checkUnknown()}
          >
            정정·상자 상태 다시 조회
          </Button>
          <Button type="button" onClick={() => void apply(pendingCommand)}>
            같은 요청으로 결과 확인
          </Button>
        </div>
      )}

      {notice && (
        <p role="status" className="text-sm text-gray-700">
          {notice}
        </p>
      )}
    </section>
  );
}
