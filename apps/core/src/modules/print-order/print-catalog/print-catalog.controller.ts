import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PermissionCheckpoints, RequirePermission, User } from '@app/authorization';
import {
  PrintKindParamDto,
  PrintQuotesBodyDto,
  PrintSizeQueryDto,
  PublishPrintProductDto,
  RepublishPrintProductDto,
} from './dto/print-catalog.dto';
import { PrintCatalogService } from './print-catalog.service';

const PUBLISH_DENIED = '아몬드템플릿 상품을 게시하려면 아몬드템플릿 관리 권한도 필요합니다.';

@ApiTags('Admin - Print Catalog')
@Controller('admin/print-catalog')
export class PrintCatalogController {
  constructor(
    private readonly service: PrintCatalogService,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @RequirePermission('marketing.almond_template.write')
  @Get(':kind/options')
  @ApiOperation({ summary: '인쇄 종류별 와우프레스 선택 옵션' })
  options(@Param() { kind }: PrintKindParamDto, @Query() size: PrintSizeQueryDto) {
    return this.service.options(kind, { width: size.width, height: size.height });
  }

  @RequirePermission('marketing.almond_template.write')
  @Post(':kind/quotes')
  @ApiOperation({ summary: '옵션 조합별 와우프레스 실제 원가 견적' })
  quotes(@Param() { kind }: PrintKindParamDto, @Body() body: PrintQuotesBodyDto) {
    return this.service.quotes(kind, { width: body.width, height: body.height }, body.combos);
  }

  // 게시가 만드는 상품과 가격은 그 템플릿 전용이라 전체 상품·가격 쓰기 권한은 보지 않는다.
  // 데코레이터는 한 키만 받으므로 템플릿 관리 권한은 핸들러에서 따로 확인한다
  @RequirePermission('marketing.almond_template.publish')
  @Post('publish')
  @HttpCode(200)
  @ApiOperation({ summary: '아몬드템플릿을 판매 상품으로 게시(이미 게시했으면 기존 상품을 돌려준다)' })
  publish(@Body() body: PublishPrintProductDto, @User() user: { userId: string; roles?: string[] }) {
    if (!this.checkpoints.check('print_catalog.publish', { roles: user.roles ?? [] }, ['marketing.almond_template.write'])) {
      throw new ForbiddenException(PUBLISH_DENIED);
    }

    return this.service.publish(body, user.userId);
  }

  // 템플릿 관리 권한은 그 템플릿으로 게시한 상품만 고친다. 연결표에 없는 옛 게시 상품을 잇는 건 상품 쓰기 권한이 있을 때만이다
  @RequirePermission('marketing.almond_template.write')
  @Post('republish')
  @HttpCode(200)
  @ApiOperation({ summary: '이미 게시한 아몬드템플릿 상품을 같은 상품의 새 버전으로 다시 게시(부자재 옵션·상품정보 반영)' })
  republish(@Body() body: RepublishPrintProductDto, @User() user: { userId: string; roles?: string[] }) {
    const allowLegacyLink = this.checkpoints.check('print_catalog.republish', { roles: user.roles ?? [] }, [
      'catalog.product.write',
    ]);

    return this.service.republish(body, user.userId, { allowLegacyLink });
  }
}
