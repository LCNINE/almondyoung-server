import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { BadRequestError } from '@app/shared';
import { DbTx, wmsSchema } from '../../inventory/schema/inventory.schema';
import { toCancelRequestView } from '../channel-cancel-request/channel-cancel-request.types';
import { OrderWorkViewOrderDto } from '../order-work-view/order-work-view.dto';
import { OrderWorkViewReader } from '../order-work-view/order-work-view.reader';
import { SalesOrderFilterDto } from '../dto/sales-order-filter.dto';
import { SalesOrderDetailExtrasReader } from './sales-order-detail-extras.reader';
import { SalesOrdersService } from './sales-orders.service';

const WORK_VIEW_MAX = 100;

type Page = Awaited<ReturnType<SalesOrdersService['list']>>;
type Extras = SalesOrderDetailExtrasReader;
type DetailedOrder = Awaited<ReturnType<typeof withDetail>>[number];

export type SalesOrderListView = Omit<Page, 'data'> & {
  data: Array<Page['data'][number] | DetailedOrder>;
  works?: OrderWorkViewOrderDto[];
};

/** 관리자 주문 화면이 한 번에 그리도록, 목록에 상세 전용 값(detail)과 상자 정보(work)를 붙인다 */
@Injectable()
export class SalesOrderListViewService {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly db: DbService<typeof wmsSchema>,
    private readonly sales: SalesOrdersService,
    private readonly extras: SalesOrderDetailExtrasReader,
    private readonly workView: OrderWorkViewReader,
  ) {}

  async list(
    params: SalesOrderFilterDto,
    personalKeywords: 'include' | 'exclude' = 'exclude',
  ): Promise<SalesOrderListView> {
    const include = new Set((params.include ?? '').split(',').map((v) => v.trim()));
    const detail = include.has('detail');
    const work = include.has('work');

    if (work && (params.limit ?? 20) > WORK_VIEW_MAX) {
      throw new BadRequestError(`include=work 는 limit ${WORK_VIEW_MAX} 이하만 받습니다`);
    }

    if (!detail && !work) {
      return this.sales.list(params, undefined, personalKeywords);
    }

    return this.db.run(async (trx): Promise<SalesOrderListView> => {
      const page = await this.sales.list(params, trx, personalKeywords);
      const ids = page.data.map((order) => order.id);
      const data = detail && ids.length > 0 ? await withDetail(page.data, ids, this.extras, trx) : page.data;

      if (!work) {
        return { ...page, data };
      }

      const works = ids.length > 0 ? await this.workView.forOrders(ids, trx) : [];

      return { ...page, data, works };
    });
  }
}

async function withDetail(orders: Page['data'], ids: string[], extras: Extras, trx: DbTx) {
  const [cancels, pending, refunds] = await Promise.all([
    extras.cancelRequests(ids, trx),
    extras.warehouseCancelPending(ids, trx),
    extras.refundLinks(ids, trx),
  ]);

  return orders.map((order) => ({
    ...order,
    cancelRequest: cancelViewOf(cancels.get(order.id)),
    refundLinks: refunds.get(order.id) ?? [],
    lines: order.lines.map((line) => ({ ...line, warehouseCancelPendingQty: pending.get(line.id) ?? 0 })),
  }));
}

// 한 주문의 이상한 행 때문에 페이지 전체가 실패하지 않게, 읽을 수 없는 행은 그 주문만 비운다
function cancelViewOf(row: Parameters<typeof toCancelRequestView>[0] | undefined) {
  if (!row) {
    return null;
  }

  try {
    return toCancelRequestView(row);
  } catch {
    return null;
  }
}
