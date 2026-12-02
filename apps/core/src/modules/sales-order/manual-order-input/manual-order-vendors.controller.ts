import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import {
  CreateManualOrderVendorDto,
  LookupManualOrderNosDto,
  LookupManualOrderProductMatchesDto,
  ManualOrderColumnMappingDto,
  ManualOrderNoListDto,
  ManualOrderProductMatchListDto,
  ManualOrderVendorDto,
  ManualOrderVendorListDto,
  UpdateManualOrderVendorDto,
  UpsertManualOrderProductMatchesDto,
} from './manual-order-vendors.dto';
import { ManualOrderVendorsService } from './manual-order-vendors.service';

@ApiTags('Manual Order Vendors')
@Controller('manual-order-vendors')
export class ManualOrderVendorsController {
  constructor(private readonly service: ManualOrderVendorsService) {}

  @RequirePermission('order.order.read')
  @Get()
  @ApiOperation({ summary: '수기 주문 판매처 목록 (비활성 포함)' })
  @ApiResponse({ status: 200, type: ManualOrderVendorListDto })
  list(): Promise<ManualOrderVendorListDto> {
    return this.service.list();
  }

  @RequirePermission('order.order.write')
  @Post()
  @ApiOperation({ summary: '수기 주문 판매처 만들기' })
  @ApiResponse({ status: 201, type: ManualOrderVendorDto })
  @ApiResponse({ status: 409, description: '같은 이름의 판매처가 있음' })
  create(@Body() dto: CreateManualOrderVendorDto): Promise<ManualOrderVendorDto> {
    return this.service.create(dto);
  }

  @RequirePermission('order.order.write')
  @Patch(':id')
  @ApiOperation({ summary: '수기 주문 판매처 이름·구분·순서·활성 바꾸기' })
  @ApiResponse({ status: 200, type: ManualOrderVendorDto })
  @ApiResponse({ status: 409, description: '같은 이름의 판매처가 있음' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateManualOrderVendorDto,
  ): Promise<ManualOrderVendorDto> {
    return this.service.update(id, dto);
  }

  @RequirePermission('order.order.write')
  @Put(':id/column-mapping')
  @ApiOperation({ summary: '판매처 주문 파일의 열 설정 저장' })
  @ApiResponse({ status: 200, type: ManualOrderVendorDto })
  saveColumnMapping(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ManualOrderColumnMappingDto,
  ): Promise<ManualOrderVendorDto> {
    return this.service.saveColumnMapping(id, dto);
  }

  @RequirePermission('order.order.read')
  @Post(':id/product-matches/lookup')
  @HttpCode(200)
  @ApiOperation({ summary: '판매처 상품명·옵션에 저장된 상품 매칭 조회' })
  @ApiResponse({ status: 200, type: ManualOrderProductMatchListDto })
  lookupMatches(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LookupManualOrderProductMatchesDto,
  ): Promise<ManualOrderProductMatchListDto> {
    return this.service.lookupMatches(id, dto);
  }

  @RequirePermission('order.order.read')
  @Post(':id/order-nos/lookup')
  @HttpCode(200)
  @ApiOperation({ summary: '이 판매처에 이미 저장된 주문번호 조회 (개인정보 없음)' })
  @ApiResponse({ status: 200, type: ManualOrderNoListDto })
  lookupOrderNos(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: LookupManualOrderNosDto,
  ): Promise<ManualOrderNoListDto> {
    return this.service.lookupOrderNos(id, dto);
  }

  @RequirePermission('order.order.write')
  @Put(':id/product-matches')
  @HttpCode(204)
  @ApiOperation({ summary: '판매처 상품 매칭 여러 건 저장 (있으면 바꾼다)' })
  @ApiResponse({ status: 204 })
  async upsertMatches(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpsertManualOrderProductMatchesDto,
  ): Promise<void> {
    await this.service.upsertMatches(id, dto);
  }
}
