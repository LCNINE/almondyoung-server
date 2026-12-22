import { Module } from '@nestjs/common';
import { ProductsModule } from '../catalog/core/products/products.module';
import { ExchangeShipmentModule } from '../fulfillment/exchange-shipment/exchange-shipment.module';
import { FulfillmentCommandModule } from '../fulfillment/fulfillment-command.module';
import { FulfillmentModule } from '../fulfillment/fulfillment.module';
import { ProductMatchingModule } from '../product-matching/product-matching.module';
import { SalesOrderModule } from '../sales-order/sales-order.module';
import { SharedModule } from '../inventory/shared/shared.module';
import { OrderEditController } from './order-edit.controller';
import { OrderEditManager } from './order-edit.manager';
import { OrderEditOutcomeReader } from './order-edit-outcome.reader';
import { OrderActionReadinessReader } from './order-action-readiness.reader';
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
import { SendExtraEditHandler } from './handlers/send-extra.handler';
import { SplitEditHandler } from './handlers/split.handler';
import { SplitUnreservedEditHandler } from './handlers/split-unreserved.handler';
import { ORDER_EDIT_HANDLERS, OrderEditHandler } from './order-edit.types';

// PermissionCheckpoints·DbService 는 전역 모듈이 준다. 보낼 것 더하기는 교환 상자 열기(ExchangeShipmentModule)·품목 이름
// (ProductsModule — CatalogModule 은 이벤트 앱 설정까지 끌고 오므로 리더를 내보내는 하위 모듈만)·상품매칭(ProductMatchingModule)을 쓴다.
@Module({
  imports: [
    FulfillmentModule,
    FulfillmentCommandModule,
    SalesOrderModule,
    ExchangeShipmentModule,
    ProductsModule,
    ProductMatchingModule,
    SharedModule,
  ],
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
    SendExtraEditHandler,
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
        SendExtraEditHandler,
      ],
    },
    OrderEditTargetReader,
    OrderEditManager,
    OrderEditOutcomeReader,
    OrderActionReadinessReader,
    OrderEditService,
  ],
})
export class OrderEditModule {}
