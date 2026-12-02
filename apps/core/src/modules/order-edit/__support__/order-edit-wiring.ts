import { DbService } from '@app/db';
import { PermissionCheckpoints } from '@app/authorization';
import { wmsSchema } from '../../inventory/schema/inventory.schema';
import { FulfillmentCommandService } from '../../fulfillment/services/fulfillment-command.service';
import { SalesOrderAmendmentsService } from '../../sales-order/services/sales-order-amendments.service';
import { OrderEditManager } from '../order-edit.manager';
import { OrderEditService } from '../order-edit.service';
import { OrderEditTargetReader } from '../order-edit-target.reader';
import type { OrderEditHandler } from '../order-edit.types';

/** 손으로 조립하는 스펙의 주문 편집 관문 — 운영 배선(OrderEditModule)과 같은 의존성. 처리기·판정 지점은 넘겨받는다. */
export function wireOrderEdit(
  dbService: DbService<typeof wmsSchema>,
  handlers: OrderEditHandler[],
  checkpoints: PermissionCheckpoints,
): { targets: OrderEditTargetReader; manager: OrderEditManager; service: OrderEditService } {
  const targets = new OrderEditTargetReader();
  const manager = new OrderEditManager(
    dbService,
    targets,
    new FulfillmentCommandService(dbService),
    new SalesOrderAmendmentsService(dbService),
    checkpoints,
    handlers,
  );
  return { targets, manager, service: new OrderEditService(manager) };
}
