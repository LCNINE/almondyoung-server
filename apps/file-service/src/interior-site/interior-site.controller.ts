import { Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { InteriorSiteService, ExtractSiteResult } from './interior-site.service';
import { RequestTenant, type RequestTenantId } from '../tenancy/request-tenant';

@ApiTags('Interior Site')
@ApiBearerAuth()
@ApiSecurity('cookie')
@Controller('files/interior-sites')
export class InteriorSiteController {
  constructor(private readonly service: InteriorSiteService) {}

  @RequirePermission('marketing.interior.write')
  @Post(':fileId/extract')
  @HttpCode(200)
  @ApiOperation({ summary: '올라온 투어 사이트 zip 을 공개 저장소에 풀어 index.html 주소를 돌려준다' })
  @ApiResponse({ status: 200, description: '압축 풀기 완료' })
  extract(
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @RequestTenant() tenant: RequestTenantId,
  ): Promise<ExtractSiteResult> {
    return this.service.extract(fileId, tenant);
  }
}
