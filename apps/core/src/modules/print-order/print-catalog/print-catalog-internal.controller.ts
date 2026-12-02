import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { InternalOnly } from '@app/authorization';
import { PrintCatalogService } from './print-catalog.service';

// ugc 가 템플릿을 상품에 연결하기 전에 그 상품이 이 템플릿으로 게시한 상품인지 묻는다
@ApiExcludeController()
@InternalOnly()
@Controller('internal/print-catalog')
export class PrintCatalogInternalController {
  constructor(private readonly service: PrintCatalogService) {}

  @Get('templates/:templateId/master')
  claimedMaster(@Param('templateId', ParseUUIDPipe) templateId: string): Promise<{ masterId: string | null }> {
    return this.service.claimedMaster(templateId);
  }
}
