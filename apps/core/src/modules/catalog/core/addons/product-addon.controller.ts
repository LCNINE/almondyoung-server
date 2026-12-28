import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { ProductAddonRecommendationDto, ProductAddonViewDto, ReplaceProductAddonsDto } from './product-addon.dto';
import { ProductAddonService } from './product-addon.service';

@ApiTags('Product Addons')
@Controller('masters/:masterId')
export class ProductAddonController {
  constructor(private readonly service: ProductAddonService) {}

  @RequirePermission('catalog.product.read')
  @Get('versions/:versionId/addons')
  @ApiOperation({ summary: '버전에 연결된 추가 상품 조회' })
  @ApiParam({ name: 'masterId' })
  @ApiParam({ name: 'versionId' })
  @ApiResponse({ status: 200, type: [ProductAddonViewDto] })
  list(@Param('masterId') masterId: string, @Param('versionId') versionId: string): Promise<ProductAddonViewDto[]> {
    return this.service.list(masterId, versionId);
  }

  @RequirePermission('catalog.product.write')
  @Put('versions/:versionId/addons')
  @ApiOperation({
    summary: 'Draft 버전의 추가 상품 연결 저장',
    description: '배열 순서가 표시 순서다. 빈 배열이면 연결을 모두 지운다. 버전을 발행해야 쇼핑몰에 반영된다.',
  })
  @ApiParam({ name: 'masterId' })
  @ApiParam({ name: 'versionId', description: 'draft 버전' })
  @ApiBody({ type: ReplaceProductAddonsDto })
  @ApiResponse({ status: 200, type: [ProductAddonViewDto] })
  @ApiResponse({ status: 400, description: 'draft 아님, 또는 연결 규칙 위반' })
  replace(
    @Param('masterId') masterId: string,
    @Param('versionId') versionId: string,
    @Body() body: ReplaceProductAddonsDto,
    @User() user: { userId: string },
  ): Promise<ProductAddonViewDto[]> {
    return this.service.replace(masterId, versionId, body.addons, undefined, user.userId);
  }

  @RequirePermission('catalog.product.read')
  @Get('addon-recommendations')
  @ApiOperation({
    summary: '추가 상품 추천',
    description: '최근 180일 본품과 함께 주문된 품목을 주문 수 순으로, 모자라면 본품의 주 카테고리 품목으로 채워 최대 10개',
  })
  @ApiParam({ name: 'masterId' })
  @ApiResponse({ status: 200, type: [ProductAddonRecommendationDto] })
  recommend(@Param('masterId') masterId: string): Promise<ProductAddonRecommendationDto[]> {
    return this.service.recommend(masterId);
  }
}
