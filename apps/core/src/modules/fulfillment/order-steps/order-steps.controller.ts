import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { OrderStepRemainingResponseDto } from './order-steps.dto';
import { OrderStepsService } from './order-steps.service';

@ApiTags('Order Steps')
@Controller('order-steps')
export class OrderStepsController {
  constructor(private readonly service: OrderStepsService) {}

  @RequirePermission('order.order.read')
  @Get('remaining')
  @ApiOperation({ summary: '주문/출고 단계 메뉴에 띄울 단계별 남은 건수' })
  @ApiResponse({ status: 200, type: OrderStepRemainingResponseDto })
  remaining(): Promise<OrderStepRemainingResponseDto> {
    return this.service.remaining();
  }
}
