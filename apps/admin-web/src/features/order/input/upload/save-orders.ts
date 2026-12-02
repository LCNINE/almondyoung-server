import type { CreateSalesOrderDto } from '@/lib/types/dto/orders';
import { describeSaveError } from '../lib/manual-order';
import {
  manualOrderConflictOf,
  type ManualOrderConflict,
} from '../lib/order-conflict';

export type SaveResult =
  | { status: 'saved' }
  | {
      status: 'duplicate';
      message: string;
      conflict: ManualOrderConflict | null;
    }
  | { status: 'failed'; message: string }
  /** 응답을 못 받아 저장됐는지 모른다. 같은 내용으로만 다시 보낸다 */
  | { status: 'unknown'; payload: CreateSalesOrderDto; message: string };

export type SaveTarget = {
  key: string;
  payload: CreateSalesOrderDto;
  /** 앞서 응답을 못 받은 주문 */
  retry: boolean;
};

async function saveOne(
  { payload, retry }: SaveTarget,
  create: (payload: CreateSalesOrderDto) => Promise<unknown>,
  findExisting: (payload: CreateSalesOrderDto) => Promise<string | null>
): Promise<SaveResult> {
  try {
    await create(payload);

    return { status: 'saved' };
  } catch (error) {
    const { kind, message } = describeSaveError(error);

    if (kind === 'invalid') {
      return { status: 'failed', message };
    }

    if (kind === 'retry') {
      return { status: 'unknown', payload, message };
    }

    const duplicate = {
      status: 'duplicate' as const,
      message,
      conflict: manualOrderConflictOf(error),
    };

    if (!retry) {
      return duplicate;
    }

    try {
      return (await findExisting(payload)) ? { status: 'saved' } : duplicate;
    } catch {
      return {
        status: 'unknown',
        payload,
        message: '저장된 주문을 확인하지 못했습니다. 다시 눌러 주세요.',
      };
    }
  }
}

/** 한 건씩 차례로 저장한다. 실패해도 나머지를 이어 간다 */
export async function saveOrders(
  targets: SaveTarget[],
  options: {
    create: (payload: CreateSalesOrderDto) => Promise<unknown>;
    findExisting: (payload: CreateSalesOrderDto) => Promise<string | null>;
    onResult: (key: string, result: SaveResult) => void;
    /** 화면을 떠났으면 남은 주문은 저장하지 않는다 */
    isActive: () => boolean;
  }
): Promise<void> {
  for (const target of targets) {
    if (!options.isActive()) {
      return;
    }

    options.onResult(
      target.key,
      await saveOne(target, options.create, options.findExisting)
    );
  }
}
