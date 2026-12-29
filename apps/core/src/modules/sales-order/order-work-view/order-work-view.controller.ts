import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { OrderCsCaseCountsReader } from './order-cs-case-counts.reader';
import { OrderWorkViewRequestDto, OrderWorkViewResponseDto } from './order-work-view.dto';
import { OrderWorkViewService } from './order-work-view.service';

@ApiTags('Sales Orders')
@Controller('sales-orders')
export class OrderWorkViewController {
  constructor(
    private readonly service: OrderWorkViewService,
    private readonly caseCounts: OrderCsCaseCountsReader,
  ) {}

  @RequirePermission('order.order.read')
  @Post('work-view')
  @HttpCode(200)
  @ApiOperation({ summary: '주문 여러 건의 매칭·구성·재고·상자·송장을 한 번에 조회 (개인정보 없음)' })
  @ApiResponse({ status: 200, type: OrderWorkViewResponseDto })
  workView(@Body() dto: OrderWorkViewRequestDto): Promise<OrderWorkViewResponseDto> {
    return this.service.forOrders(dto.salesOrderIds);
  }

  @RequirePermission('cs.inquiry.read')
  @Post('cs-case-counts')
  @HttpCode(200)
  @ApiOperation({ summary: '주문 최대 100건에 연결된 CS 사례 건수 조회' })
  async csCaseCounts(@Body() dto: OrderWorkViewRequestDto): Promise<{ counts: Record<string, number> }> {
    return { counts: await this.caseCounts.forOrders(dto.salesOrderIds) };
  }
}
