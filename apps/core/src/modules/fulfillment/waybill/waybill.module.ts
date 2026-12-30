import { Module } from '@nestjs/common';
import { FulfillmentCommandModule } from '../fulfillment-command.module';
import { HANJIN_CONFIG } from './waybill.tokens';
import { CarrierGatewayRegistry } from './carrier/carrier-gateway.registry';
import { buildCarrierGatewayRegistry, buildHanjinConfig } from './carrier/hanjin/carrier-gateway.factory';
import { LabelRendererModule } from '../../../platform/label/label-renderer.module';
import { WaybillRepository } from './waybill.repository';
import { WaybillReader } from './waybill.reader';
import { WaybillIssueMachine } from './waybill-issue.machine';
import { WaybillManager } from './waybill.manager';
import { WaybillService } from './waybill.service';
import { WaybillController } from './waybill.controller';
import { WaybillLabelManager } from './waybill-label.manager';
import { WaybillLabelContentAssembler } from './waybill-label-content.assembler';
import { WaybillLabelPrintRepository } from './waybill-label-print.repository';
import { WaybillLabelPrintManager } from './waybill-label-print.manager';
import { WaybillLabelStateReader } from './waybill-label-state.reader';
import { WaybillLabelService } from './waybill-label.service';
import { WaybillLabelController } from './waybill-label.controller';
import { WaybillPrintRequestRepository } from './waybill-print-request.repository';
import { WaybillPrintRequestManager } from './waybill-print-request.manager';
import { WaybillPrintRequestService } from './waybill-print-request.service';
import { WaybillPrintRequestController } from './waybill-print-request.controller';
import { LabelCurrencyGuard } from './label-currency.guard';
import { DemoCarrierRepository } from './carrier/demo/demo-carrier.repository';
import { StockAllocationModule } from '../stock-allocation/stock-allocation.module';

@Module({
  // FulfillmentCommandService(WaybillManager 의존) 획득. 방향 반전 완료 — FulfillmentModule 이 WaybillModule 을 import(spec §12.1).
  // StockAllocationSettler: 송장을 잃은 planned 상자를 draft 로 돌리며(returnIdleToDraft) 배정을 맞춘다.
  imports: [FulfillmentCommandModule, LabelRendererModule, StockAllocationModule],
  controllers: [WaybillController, WaybillLabelController, WaybillPrintRequestController],
  providers: [
    { provide: HANJIN_CONFIG, useFactory: buildHanjinConfig },
    {
      provide: CarrierGatewayRegistry,
      useFactory: buildCarrierGatewayRegistry,
      inject: [HANJIN_CONFIG, DemoCarrierRepository],
    },
    DemoCarrierRepository,
    WaybillRepository,
    WaybillReader,
    WaybillIssueMachine,
    WaybillManager,
    WaybillService,
    WaybillLabelContentAssembler,
    WaybillLabelPrintRepository,
    WaybillLabelManager,
    WaybillLabelPrintManager,
    WaybillLabelStateReader,
    WaybillLabelService,
    WaybillPrintRequestRepository,
    WaybillPrintRequestManager,
    WaybillPrintRequestService,
    LabelCurrencyGuard,
  ],
  // CarrierGatewayRegistry: 배송추적 폴러(FulfillmentModule)가 캐리어 추적을 부른다(#917).
  // WaybillRepository: 직배 시트 적용(FulfillmentModule)이 입점사 수기 송장을 쓴다(K3 PR5) — 입점사 상자는 발급·등록 문을 타지 않는다.
  // HANJIN_CONFIG: 반품 회수 워커(SalesOrderModule)가 수하인(창고)·지불조건을 읽는다(K8 PR9).
  exports: [
    WaybillService,
    CarrierGatewayRegistry,
    LabelCurrencyGuard,
    WaybillLabelStateReader,
    WaybillRepository,
    HANJIN_CONFIG,
  ],
})
export class WaybillModule {}
