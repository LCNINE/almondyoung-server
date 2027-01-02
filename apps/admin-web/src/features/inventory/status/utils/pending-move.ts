import type {
  MoveBatchRequestDto,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import type { BatchResult } from './batch';
import { createPendingRequest, type Pending } from './pending-request';

export type MoveRequest = {
  key: string;
  warehouse: Pick<WarehouseDto, 'id' | 'name'>;
  names: string[];
  toCode: string;
  body: MoveBatchRequestDto;
  result: BatchResult;
};

export function pendingMoveText({
  request: { warehouse, names, toCode },
  unsure,
}: Pending<MoveRequest>): string {
  const rest = names.length > 1 ? ` 외 옵션 ${names.length - 1}개` : '';
  const what = `${warehouse.name} 위치 변경(${names[0]}${rest} → ${toCode})`;

  return unsure
    ? `${what}의 결과를 확인하지 못했어요`
    : `${what}을 보내고 있어요`;
}

export const {
  get: getPendingMove,
  usePending: usePendingMove,
  send: sendMove,
} = createPendingRequest<MoveRequest>({
  windowName: '위치변경',
  textOf: pendingMoveText,
  keepUnsure: true,
});
