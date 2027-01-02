import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PiiExport, PiiResponse, RequirePermission, User } from '@app/authorization';
import {
  CreateSalesOrderExportDto,
  SalesOrderExportCreatedDto,
  SalesOrderExportListDto,
  SalesOrderExportRowsDto,
  SalesOrderExportRowsQueryDto,
} from './sales-order-export.dto';
import { SalesOrderExportService } from './sales-order-export.service';

type AuthenticatedUser = { userId?: string; id?: string; sub?: string; roles?: readonly string[] };

function actorOf(user: AuthenticatedUser | undefined): string {
  const id = user?.userId ?? user?.id ?? user?.sub;

  if (!id) {
    throw new UnauthorizedException('Authenticated actor is required');
  }

  return id;
}

@ApiTags('Sales Order Exports')
@Controller('sales-order-exports')
export class SalesOrderExportController {
  constructor(private readonly service: SalesOrderExportService) {}

  @RequirePermission('order.order.export')
  @Post()
  @ApiOperation({ summary: '주문 엑셀 내보내기 작업 만들기. 대상 주문 id 를 고정한다' })
  @ApiResponse({ status: 201, type: SalesOrderExportCreatedDto })
  create(
    @Body() dto: CreateSalesOrderExportDto,
    @User() user?: AuthenticatedUser,
  ): Promise<SalesOrderExportCreatedDto> {
    return this.service.create(dto, actorOf(user), user);
  }

  @RequirePermission('order.order.export')
  @Get()
  @ApiOperation({ summary: '내 내보내기 작업 최근 20개' })
  @ApiResponse({ status: 200, type: SalesOrderExportListDto })
  listMine(@User() user?: AuthenticatedUser): Promise<SalesOrderExportListDto> {
    return this.service.listMine(actorOf(user));
  }

  @PiiResponse({
    fields: {
      'rows[].customerName': 'name',
      'rows[].recipientName': 'name',
      'rows[].phone': 'phone',
      'rows[].postalCode': 'postal',
      'rows[].roadAddress': 'address',
      'rows[].detailAddress': 'text',
      'rows[].deliveryNote': 'text',
      'rows[].memo': 'text',
    },
    subjects: [{ path: 'rows[].salesOrderId', type: 'sales_order' }],
  })
  @PiiExport()
  @RequirePermission('order.order.export')
  @Get(':id/rows')
  @ApiOperation({ summary: '내보내기 작업의 주문 줄. 한 쪽에 500주문' })
  @ApiResponse({ status: 200, type: SalesOrderExportRowsDto })
  rows(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: SalesOrderExportRowsQueryDto,
    @User() user?: AuthenticatedUser,
  ): Promise<SalesOrderExportRowsDto> {
    return this.service.rows(id, actorOf(user), query.page ?? 1);
  }

  @RequirePermission('order.order.export')
  @Post(':id/downloaded')
  @HttpCode(204)
  @ApiOperation({ summary: '내보내기 작업 내려받기 완료 표시' })
  @ApiResponse({ status: 204 })
  async markDownloaded(@Param('id', new ParseUUIDPipe()) id: string, @User() user?: AuthenticatedUser): Promise<void> {
    await this.service.markDownloaded(id, actorOf(user));
  }
}
