'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useUpdateWarehouse, useWarehouses } from '@/lib/services/inventory';
import { Can } from '@/components/auth/can';
import type { WarehouseDto } from '@/lib/types/dto/inventory';
import {
  methodsForStrategies,
  PICKING_METHOD_LABELS,
} from '@/lib/utils/picking-method';
import { WAREHOUSE_TYPE_LABELS } from '../../lib/labels';
import { PickingMethodDialog } from '../picking-method-dialog';
import { SellableToggle } from '../sellable-toggle';
import { ReturnsToggle } from '../returns-toggle';

export function WarehousesTable() {
  const { data: warehouses = [], isLoading } = useWarehouses();
  const [editRow, setEditRow] = useState<WarehouseDto | null>(null);

  return (
    <div className="px-4 py-4">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>이름</TableHead>
            <TableHead>타입</TableHead>
            <TableHead>위치</TableHead>
            <TableHead>판매</TableHead>
            <TableHead>반품 수취</TableHead>
            <TableHead>피킹 방식</TableHead>
            <TableHead className="w-24" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && (
            <TableRow>
              <TableCell colSpan={7}>불러오는 중...</TableCell>
            </TableRow>
          )}
          {!isLoading && warehouses.length === 0 && (
            <TableRow>
              <TableCell colSpan={7}>등록된 창고가 없습니다.</TableCell>
            </TableRow>
          )}
          {warehouses.map((warehouse) => {
            const methods = methodsForStrategies(
              warehouse.supportedPickingStrategies ?? []
            );
            return (
              <TableRow key={warehouse.id}>
                <TableCell className="font-medium">{warehouse.name}</TableCell>
                <TableCell>
                  {WAREHOUSE_TYPE_LABELS[warehouse.type] ?? warehouse.type}
                </TableCell>
                <TableCell>{warehouse.location || '-'}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <SellableToggle warehouse={warehouse} />
                    {!warehouse.isSellable && (
                      // 스위치만으로는 "왜 이 창고 재고가 안 팔리지" 를 설명하지 못한다.
                      <span className="text-muted-foreground text-xs">
                        판매가능수량 제외
                      </span>
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  <ReturnsToggle warehouse={warehouse} />
                </TableCell>
                <TableCell>
                  {methods.length === 0 ? (
                    // 빈 값은 유효한 저장이면서 동시에 출고 정지를 뜻한다 — 화면에서 보여야 한다.
                    <span className="text-destructive">
                      ⚠ 설정 없음 — 출고 배치 생성 불가
                    </span>
                  ) : (
                    methods
                      .map((method) => PICKING_METHOD_LABELS[method])
                      .join(', ')
                  )}
                </TableCell>
                <TableCell>
                  <Can run={useUpdateWarehouse}>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setEditRow(warehouse)}
                    >
                      편집
                    </Button>
                  </Can>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <PickingMethodDialog
        open={!!editRow}
        onOpenChange={(open) => {
          if (!open) setEditRow(null);
        }}
        warehouse={editRow}
      />
    </div>
  );
}
