import { Module } from '@nestjs/common';
import { FulfillmentCommandModule } from '../fulfillment/fulfillment-command.module';
import { FulfillmentModule } from '../fulfillment/fulfillment.module';
import { SalesOrderModule } from '../sales-order/sales-order.module';
import { OrderEditController } from './order-edit.controller';
import { OrderEditManager } from './order-edit.manager';
import { OrderEditService } from './order-edit.service';
import { OrderEditTargetReader } from './order-edit-target.reader';
import { AllocationTierEditHandler } from './handlers/allocation-tier.handler';
import { CancelEditHandler } from './handlers/cancel.handler';
import { ConsolidateEditHandler } from './handlers/consolidate.handler';
import { DirectDeliveryEditHandler } from './handlers/direct-delivery.handler';
import {
  DirectDeliveryDispatchEditHandler,
  DirectDeliveryReturnEditHandler,
} from './handlers/direct-delivery-followup.handler';
import { LineCompositionEditHandler } from './handlers/line-composition.handler';
import { RecipientEditHandler } from './handlers/recipient.handler';
import { SplitEditHandler } from './handlers/split.handler';
import { SplitUnreservedEditHandler } from './handlers/split-unreserved.handler';
import { ORDER_EDIT_HANDLERS, OrderEditHandler } from './order-edit.types';

// PermissionCheckpoints·DbService 는 전역 모듈이 준다.
@Module({
  imports: [FulfillmentModule, FulfillmentCommandModule, SalesOrderModule],
  controllers: [OrderEditController],
  providers: [
    AllocationTierEditHandler,
    LineCompositionEditHandler,
    SplitUnreservedEditHandler,
    SplitEditHandler,
    DirectDeliveryEditHandler,
    DirectDeliveryDispatchEditHandler,
    DirectDeliveryReturnEditHandler,
    RecipientEditHandler,
    ConsolidateEditHandler,
    CancelEditHandler,
    {
      provide: ORDER_EDIT_HANDLERS,
      useFactory: (...handlers: OrderEditHandler[]) => handlers,
      inject: [
        AllocationTierEditHandler,
        LineCompositionEditHandler,
        SplitUnreservedEditHandler,
        SplitEditHandler,
        DirectDeliveryEditHandler,
        DirectDeliveryDispatchEditHandler,
        DirectDeliveryReturnEditHandler,
        RecipientEditHandler,
        ConsolidateEditHandler,
        CancelEditHandler,
      ],
    },
    OrderEditTargetReader,
    OrderEditManager,
    OrderEditService,
  ],
})
export class OrderEditModule {}
