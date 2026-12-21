'use client';

import { useRef, useState } from 'react';
import { BlockedReason } from '@/components/auth/blocked-reason';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { usePermissionCheck } from '@/hooks/use-permission';
import { parseServerError } from '@/lib/api/server-error';
import { permissionLabel } from '@/lib/auth/permission-labels';
import {
  useConfirmSupplierDelivery,
  useSupplierDeliveryRecord,
} from '@/lib/services/orders/supplier-delivery';
import type { ShipmentAdminDetail } from '@/lib/types/dto/fulfillment';
import { useOperatorNames } from './operation-operator';

export function SupplierDeliveryConfirmation({
  shipment,
}: {
  shipment: ShipmentAdminDetail;
}) {
  const [evidence, setEvidence] = useState('');
  const key = useRef<string | null>(null);
  const mutation = useConfirmSupplierDelivery();
  const record = useSupplierDeliveryRecord(
    shipment.id,
    !!shipment.supplierId && shipment.status === 'delivered'
  );
  const { blockedReason } = usePermissionCheck();
  const reason = blockedReason(useConfirmSupplierDelivery);
  const confirmed = record.data?.confirmed ? record.data : null;
  const operatorName = useOperatorNames([confirmed?.actorId]);
  const failure = mutation.isError ? parseServerError(mutation.error) : null;
  const failureMessage =
    failure?.status === 403
      ? `이 작업을 할 권한이 없어졌어요. ${permissionLabel('fulfillment.supplier.delivery_confirm')} 권한을 확인해 주세요.`
      : failure?.status !== null &&
          failure?.status !== undefined &&
          failure.status >= 400 &&
          failure.status < 500
        ? failure.message
        : '처리 결과를 확인하지 못했습니다. 같은 근거로 다시 시도해 주세요.';
  const attempt = [...shipment.dispatchAttempts].sort(
    (a, b) => b.attemptNo - a.attemptNo
  )[0];
  const waybill = shipment.waybills.find(
    (entry) => entry.id === attempt?.waybillId
  );
  const eligible =
    !!shipment.supplierId &&
    ['shipped', 'in_transit'].includes(shipment.status) &&
    attempt?.status === 'dispatched' &&
    waybill?.status === 'used' &&
    !!waybill.trackingNo;

  if (!shipment.supplierId) return null;

  return (
    <section className="space-y-3 rounded-md border p-3">
      <h4 className="text-sm font-semibold">공급처 배송 확인</h4>
      {shipment.status === 'delivered' ? (
        record.isPending ? (
          <p className="text-sm">배송 확인 기록을 읽는 중입니다.</p>
        ) : record.isError ? (
          <p role="alert" className="text-sm">
            배송 확인 기록을 읽지 못했습니다. 화면을 다시 열어 주세요.
          </p>
        ) : confirmed ? (
          <div className="space-y-1 text-sm">
            <p>
              배송 확인 시각:{' '}
              {new Date(confirmed.confirmedAt).toLocaleString('ko-KR')}
            </p>
            <p>
              확인자:{' '}
              {operatorName(confirmed.actorId) ||
                `확인자 ID 끝자리 ${confirmed.actorId.slice(-8)}`}
            </p>
            <p>확인 근거: {confirmed.evidence}</p>
          </div>
        ) : (
          <p className="text-sm">
            배송 완료된 상자입니다. 확인 기록은 없습니다.
          </p>
        )
      ) : eligible ? (
        <>
          <p className="text-sm text-muted-foreground">
            공급처에 실제 배송완료를 확인한 뒤 근거를 남겨 주세요. 확인 후에는
            발송을 되돌릴 수 없습니다.
          </p>
          {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
          <Textarea
            aria-label="배송 확인 근거"
            value={evidence}
            maxLength={1000}
            disabled={!!reason}
            onChange={(event) => {
              setEvidence(event.target.value);
              key.current = null;
            }}
            placeholder="확인한 경로와 내용을 적어 주세요. 고객 이름·연락처·주소는 적지 마세요"
          />
          <BlockedReason reason={reason}>
            {(blocked) => (
              <Button
                {...blocked}
                disabled={!evidence.trim() || mutation.isPending}
                onClick={
                  reason
                    ? undefined
                    : () => {
                        key.current ??= crypto.randomUUID();
                        mutation.mutate(
                          {
                            shipmentId: shipment.id,
                            evidence: evidence.trim(),
                            idempotencyKey: key.current,
                          },
                          {
                            onError: (error) => {
                              const status = parseServerError(error).status;
                              if (
                                status !== null &&
                                status >= 400 &&
                                status < 500
                              ) {
                                key.current = null;
                              }
                            },
                          }
                        );
                      }
                }
              >
                {mutation.isPending ? '확인 중…' : '배송 확인'}
              </Button>
            )}
          </BlockedReason>
          {mutation.isError && <p role="alert">{failureMessage}</p>}
          {mutation.data && (
            <p role="status">
              {mutation.data.result === 'already_confirmed'
                ? '이미 배송 확인된 상자입니다.'
                : '배송 확인을 기록했습니다.'}
            </p>
          )}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          발송된 공급처 상자와 사용한 송장이 확인되면 배송을 확인할 수 있습니다.
        </p>
      )}
      {shipment.status === 'delivered' && (
        <p className="text-sm text-muted-foreground">
          배송 확인 뒤에는 출고를 되돌리거나 이 화면에서 송장번호를 고칠 수
          없습니다. 송장번호가 잘못됐다면 공급처에 실제 배송 여부와 올바른
          번호를 확인한 뒤, 주문·상자 정보와 공급처가 준 실제 송장번호를 CS
          담당자에게 전달해 주세요.
        </p>
      )}
    </section>
  );
}
