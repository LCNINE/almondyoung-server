import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { UgcInternalAuth } from '../../shared/decorators/internal-auth.decorator';
import { AlmondTemplatesService } from '../services/almond-templates.service';
import { type AlmondTemplatePublishCheck } from '../types/almond-template.types';

@ApiTags('Almond Templates (internal)')
@ApiBearerAuth()
@Controller('internal/almond-templates')
export class InternalAlmondTemplatesController {
  constructor(private readonly service: AlmondTemplatesService) {}

  @Get(':id')
  @UgcInternalAuth()
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: '상품 게시 전 대조할 템플릿 종류·크기·인쇄 전 확인 (내부 호출). 삭제된 템플릿은 404' })
  @ApiResponse({ status: 404 })
  get(@Param('id', ParseUUIDPipe) id: string): Promise<AlmondTemplatePublishCheck> {
    return this.service.getPublishCheck(id);
  }
}
