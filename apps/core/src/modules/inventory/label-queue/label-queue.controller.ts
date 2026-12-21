import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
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
    return this.service.list(query.sort ?? 'created');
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
