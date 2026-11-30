import { Controller, Delete, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { StockPriorityReplacedError } from '../stock-priority/stock-priority.errors';

/**
 * 옛 예약 행 해제 라우트. 409 `STOCK_PRIORITY_REPLACED` 만 답한다 — 예약을 풀어도 배정 함수가 곧바로 다시 주므로
 * 그 의도는 주문 순위(보류·후순위)로 말한다. 라우트는 3단계(contract)가 지운다.
 */
@ApiTags('Inventory - Reservations')
@Controller('inventory/reservations')
export class ReservationReleaseController {
  @RequirePermission('inventory.stock.adjust')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '(바뀜) 예약 해제',
    description: '예약 해제는 주문 순위(보류·후순위)로 바뀌어 409 `STOCK_PRIORITY_REPLACED` 만 답한다.',
  })
  @ApiParam({ name: 'id', description: '예약 ID' })
  @ApiResponse({ status: 409, description: '`STOCK_PRIORITY_REPLACED` — 예약 해제는 주문 순위로 바뀌었다' })
  @ApiResponse({ status: 403, description: '재고 원장 조정 권한이 없습니다.' })
  release(): never {
    throw new StockPriorityReplacedError();
  }
}
