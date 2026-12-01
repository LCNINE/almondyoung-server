import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import {
  ManualOrderVendorCategoryDto,
  ManualOrderVendorCategoryListDto,
  SaveManualOrderVendorCategoryDto,
} from './manual-order-vendor-categories.dto';
import { ManualOrderVendorCategoriesService } from './manual-order-vendor-categories.service';

@ApiTags('Manual Order Vendor Categories')
@Controller('manual-order-vendor-categories')
export class ManualOrderVendorCategoriesController {
  constructor(private readonly service: ManualOrderVendorCategoriesService) {}

  @RequirePermission('order.order.read')
  @Get()
  @ApiOperation({ summary: '수기 주문 판매처 분류 목록' })
  @ApiResponse({ status: 200, type: ManualOrderVendorCategoryListDto })
  list(): Promise<ManualOrderVendorCategoryListDto> {
    return this.service.list();
  }

  @RequirePermission('order.order.write')
  @Post()
  @ApiOperation({ summary: '수기 주문 판매처 분류 만들기' })
  @ApiResponse({ status: 201, type: ManualOrderVendorCategoryDto })
  @ApiResponse({ status: 409, description: '같은 이름의 분류가 있음' })
  create(@Body() dto: SaveManualOrderVendorCategoryDto): Promise<ManualOrderVendorCategoryDto> {
    return this.service.create(dto);
  }

  @RequirePermission('order.order.write')
  @Patch(':id')
  @HttpCode(204)
  @ApiOperation({ summary: '수기 주문 판매처 분류 이름 바꾸기' })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 409, description: '같은 이름의 분류가 있음' })
  async rename(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveManualOrderVendorCategoryDto,
  ): Promise<void> {
    await this.service.rename(id, dto);
  }

  @RequirePermission('order.order.write')
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: '수기 주문 판매처 분류 삭제. 든 판매처는 미분류가 된다' })
  @ApiResponse({ status: 204 })
  async remove(@Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await this.service.remove(id);
  }
}
