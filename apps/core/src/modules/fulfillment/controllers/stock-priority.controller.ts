import { Controller, Get, Post } from '@nestjs/common';
import { ApiConflictResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import {
  StockPriorityCancelResultDto,
  StockPriorityPreviewDto,
  StockPriorityResultDto,
} from '../dto/stock-priority.dto';
import { StockPriorityReplacedError } from '../stock-priority/stock-priority.errors';

const REPLACED = { description: '`STOCK_PRIORITY_REPLACED` — 우선할당은 주문 순위로 바뀌었다' };

/**
 * 옛 우선할당 라우트. 본문 없이 409 `STOCK_PRIORITY_REPLACED` 만 답한다 — 옛 화면이 부르면 그 문구가 보인다.
 * 라우트·권한·DTO 는 3단계(contract)가 지울 때까지 그대로 둔다.
 */
@ApiTags('Outbound')
@Controller('shipments')
export class StockPriorityController {
  @RequirePermission('fulfillment.shipment.read')
  @Get(':id/stock-priority')
  @ApiOperation({ summary: '(바뀜) 우선할당 미리보기 — 주문 순위로 바뀌어 409 만 답한다' })
  @ApiOkResponse({ type: StockPriorityPreviewDto })
  @ApiConflictResponse(REPLACED)
  preview(): never {
    throw new StockPriorityReplacedError();
  }

  @RequirePermission('fulfillment.reservation.transfer')
  @Post(':id/stock-priority')
  @ApiOkResponse({ type: StockPriorityResultDto })
  @ApiConflictResponse(REPLACED)
  prioritize(): never {
    throw new StockPriorityReplacedError();
  }

  @RequirePermission('fulfillment.reservation.transfer')
  @Post(':id/stock-priority/cancel')
  @ApiOkResponse({ type: StockPriorityCancelResultDto })
  @ApiConflictResponse(REPLACED)
  cancel(): never {
    throw new StockPriorityReplacedError();
  }
}
