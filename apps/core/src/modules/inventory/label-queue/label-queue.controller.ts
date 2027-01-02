import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { WarehouseActor, warehouseOperationContext } from '../core/services/warehouse-operation-contract';
import {
  LabelQueueAddDto,
  LabelQueueAddResultDto,
  LabelQueueConsumeDto,
  LabelQueueConsumeResultDto,
  LabelQueueDeleteDto,
  LabelQueueDeleteResultDto,
  LabelQueueLineDto,
  LabelQueueListDto,
  LabelQueueListQueryDto,
  LabelQueueReceiveDto,
  LabelQueueReceiveResultDto,
  LabelQueueSetCopiesDto,
} from './label-queue.dto';
import { LabelQueueService } from './label-queue.service';

@ApiTags('Inventory')
@Controller('inventory/label-queue')
export class LabelQueueController {
  constructor(private readonly service: LabelQueueService) {}

  @RequirePermission('inventory.stock.read')
  @Get()
  @ApiOperation({ summary: '바코드 인쇄대기 목록' })
  @ApiResponse({ status: 200, type: LabelQueueListDto })
  list(@Query() query: LabelQueueListQueryDto): Promise<LabelQueueListDto> {
    return this.service.list(query.sort ?? 'created', query.warehouseId);
  }

  @RequirePermission('inventory.stock.read')
  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: '인쇄대기에 쌓기 — 같은 SKU·입고 여부는 매수를 더한다' })
  @ApiResponse({ status: 200, type: LabelQueueAddResultDto })
  add(@Body() dto: LabelQueueAddDto): Promise<LabelQueueAddResultDto> {
    return this.service.add(dto);
  }

  @RequirePermission('inventory.stock.read')
  @Post('delete')
  @HttpCode(200)
  @ApiOperation({ summary: '인쇄대기 줄 지우기 — ids 또는 all' })
  @ApiResponse({ status: 200, type: LabelQueueDeleteResultDto })
  remove(@Body() dto: LabelQueueDeleteDto): Promise<LabelQueueDeleteResultDto> {
    return this.service.remove(dto);
  }

  @RequirePermission('inventory.stock.read')
  @Post('consume')
  @HttpCode(200)
  @ApiOperation({ summary: '인쇄한 매수만큼 빼고, 0 이 된 줄은 지운다' })
  @ApiResponse({ status: 200, type: LabelQueueConsumeResultDto })
  consume(@Body() dto: LabelQueueConsumeDto): Promise<LabelQueueConsumeResultDto> {
    return this.service.consume(dto);
  }

  @RequirePermission('inventory.stock.operate')
  @Post('receive')
  @HttpCode(200)
  @ApiOperation({ summary: '고른 줄 가운데 미입고 줄을 매수만큼 입고하고 입고됨으로 옮긴다' })
  @ApiResponse({ status: 200, type: LabelQueueReceiveResultDto })
  receive(
    @Body() dto: LabelQueueReceiveDto,
    @User() user?: WarehouseActor,
    @Headers('idempotency-key') headerKey?: string,
  ): Promise<LabelQueueReceiveResultDto> {
    const actorId = warehouseOperationContext(dto, user, headerKey);
    return this.service.receive(dto, actorId);
  }

  @RequirePermission('inventory.stock.read')
  @Patch(':id')
  @ApiOperation({ summary: '인쇄대기 줄 매수 바꾸기' })
  @ApiResponse({ status: 200, type: LabelQueueLineDto })
  setCopies(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LabelQueueSetCopiesDto,
  ): Promise<LabelQueueLineDto> {
    return this.service.setCopies(id, dto.copies);
  }
}
