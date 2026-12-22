'use client';

import { useState } from 'react';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { parseServerError } from '@/lib/api/server-error';
import {
  useAssignCustomerReturnDestination,
  useCustomerReturnDestinationWarehouses,
} from '@/lib/services/customer-returns';
import type { CustomerReturnView } from '@/lib/types/dto/customer-returns';

export function ReturnDestination({ view }: { view: CustomerReturnView }) {
  const [warehouseId, setWarehouseId] = useState('');
  const { data: warehouses = [], isSuccess: warehousesLoaded } =
    useCustomerReturnDestinationWarehouses();
  const mutation = useAssignCustomerReturnDestination();
  const failure = mutation.isError ? parseServerError(mutation.error) : null;
  const failureMessage =
    failure?.status !== null &&
    failure?.status !== undefined &&
    failure.status >= 400 &&
    failure.status < 500
      ? failure.message
      : '창고를 지정하지 못했습니다. 반품 상태를 새로 확인해 주세요.';

  if (view.destinationWarehouseId) {
    const warehouse = warehouses.find(
      (entry) => entry.id === view.destinationWarehouseId
    );
    return <p>반품 받을 창고: {warehouse?.name ?? '지정됨'}</p>;
  }
  if (!view.destinationAssignable) return null;

  return (
    <section className="space-y-2 rounded-md border p-3">
      <p className="font-medium">반품 받을 창고 미정</p>
      <p className="text-muted-foreground">
        공급처 배송 반품은 우리 창고를 지정해야 도착 등록을 할 수 있습니다.
      </p>
      <Can run={useAssignCustomerReturnDestination}>
        {warehousesLoaded && warehouses.length === 0 && (
          <p role="status">
            반품을 받을 창고가 없습니다. 창고 관리자에게 반품 수취 설정을 요청해
            주세요.
          </p>
        )}
        <select
          aria-label="반품 받을 창고"
          className="w-full rounded-md border bg-background px-3 py-2"
          value={warehouseId}
          onChange={(event) => setWarehouseId(event.target.value)}
        >
          <option value="">창고 선택</option>
          {warehouses.map((warehouse) => (
            <option key={warehouse.id} value={warehouse.id}>
              {warehouse.name}
            </option>
          ))}
        </select>
        <Button
          disabled={!warehouseId || mutation.isPending}
          onClick={() => mutation.mutate({ id: view.id, warehouseId })}
        >
          받을 창고 지정
        </Button>
        {mutation.isError && <p role="alert">{failureMessage}</p>}
      </Can>
    </section>
  );
}
