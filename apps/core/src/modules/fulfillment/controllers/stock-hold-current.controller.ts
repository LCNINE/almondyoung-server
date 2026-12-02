import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { StockHoldCurrentDto } from '../dto/stock-hold-current.dto';
import { StockHoldCurrentReader } from '../stock-hold/stock-hold-current.reader';

@ApiTags('Outbound')
@Controller('shipments')
export class StockHoldCurrentController {
  constructor(private readonly reader: StockHoldCurrentReader) {}

  @RequirePermission('fulfillment.order.read')
  @Get(':id/stock-hold')
  @ApiOperation({ summary: '배정 제외·발송 보류의 현재 상태를 읽는다' })
  @ApiOkResponse({ type: StockHoldCurrentDto })
  current(@Param('id', ParseUUIDPipe) shipmentId: string): Promise<StockHoldCurrentDto> {
    return this.reader.load(shipmentId);
  }
}
