'use client';

import { useRef, useState } from 'react';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { parseServerError } from '@/lib/api/server-error';
import { permissionLabel } from '@/lib/auth/permission-labels';
import { useConfirmSupplierDelivery } from '@/lib/services/orders/supplier-delivery';
import type { ShipmentAdminDetail } from '@/lib/types/dto/fulfillment';

export function SupplierDeliveryConfirmation({
  shipment,
}: {
  shipment: ShipmentAdminDetail;
}) {
  const [evidence, setEvidence] = useState('');
  const key = useRef<string | null>(null);
  const mutation = useConfirmSupplierDelivery();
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
        <p className="text-sm">배송 완료된 상자입니다.</p>
      ) : eligible ? (
        <Can run={useConfirmSupplierDelivery}>
          <p className="text-sm text-muted-foreground">
            공급처에 실제 배송완료를 확인한 뒤 근거를 남겨 주세요. 확인 후에는
            발송을 되돌릴 수 없습니다.
          </p>
          <Textarea
            aria-label="배송 확인 근거"
            value={evidence}
            maxLength={1000}
            onChange={(event) => {
              setEvidence(event.target.value);
              key.current = null;
            }}
            placeholder="확인한 경로와 내용을 적어 주세요. 고객 이름·연락처·주소는 적지 마세요"
          />
          <Button
            disabled={!evidence.trim() || mutation.isPending}
            onClick={() => {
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
                    if (status !== null && status >= 400 && status < 500) {
                      key.current = null;
                    }
                  },
                }
              );
            }}
          >
            {mutation.isPending ? '확인 중…' : '배송 확인'}
          </Button>
          {mutation.isError && <p role="alert">{failureMessage}</p>}
          {mutation.data && (
            <p role="status">
              {mutation.data.result === 'already_confirmed'
                ? '이미 배송 확인된 상자입니다.'
                : '배송 확인을 기록했습니다.'}
            </p>
          )}
        </Can>
      ) : (
        <p className="text-sm text-muted-foreground">
          발송된 공급처 상자와 사용한 송장이 확인되면 배송을 확인할 수 있습니다.
        </p>
      )}
    </section>
  );
}
