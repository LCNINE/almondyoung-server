import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { OrderStepCountResponseDto } from './order-steps.dto';
import { OrderStepsService } from './order-steps.service';

@ApiTags('Order Steps')
@Controller('order-steps')
export class OrderStepsController {
  constructor(private readonly service: OrderStepsService) {}

  @RequirePermission('order.order.read')
  @Get('matching/remaining')
  @ApiOperation({ summary: '1-2 자동매칭: 오늘 주문 중 재고 연결 안 된 상품 수' })
  @ApiResponse({ status: 200, type: OrderStepCountResponseDto })
  matching(): Promise<OrderStepCountResponseDto> {
    return this.service.matching();
  }

  @RequirePermission('fulfillment.shipment.read')
  @Get('outbound-batches/remaining')
  @ApiOperation({ summary: '4-1 출고 진행: 끝나지 않은(생성됨·피킹 중) 출고 차수' })
  @ApiResponse({ status: 200, type: OrderStepCountResponseDto })
  outboundBatches(): Promise<OrderStepCountResponseDto> {
    return this.service.outboundBatches();
  }
}
