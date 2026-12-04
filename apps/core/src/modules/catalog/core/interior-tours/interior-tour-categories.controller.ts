import { Public, RequirePermission } from '@app/authorization';
import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { InteriorTourCategoryResponseDto, SaveInteriorTourCategoriesDto } from './dto';
import { InteriorToursService } from './interior-tours.service';

@ApiTags('Interior Tours')
@Controller('interior-tour-categories')
export class InteriorTourCategoriesController {
  constructor(private readonly interiorToursService: InteriorToursService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: '인테리어 업종 목록 (매장 수 포함)' })
  @ApiResponse({ status: 200, type: [InteriorTourCategoryResponseDto] })
  async list(): Promise<InteriorTourCategoryResponseDto[]> {
    return this.interiorToursService.listCategories();
  }

  @RequirePermission('marketing.interior.write')
  @Put()
  @ApiBearerAuth()
  @ApiOperation({
    summary: '인테리어 업종 저장 (관리자)',
    description:
      '목록 전체를 순서대로 보낸다. 빠진 업종은 지워지고, 매장이 있는 업종은 지울 수 없다. knownIds 는 화면이 불러온 업종 ID 전체이며, 그 사이 목록이 바뀌었으면 409 다.',
  })
  @ApiBody({ type: SaveInteriorTourCategoriesDto })
  @ApiResponse({ status: 200, type: [InteriorTourCategoryResponseDto] })
  @ApiResponse({ status: 409, description: '매장이 있는 업종을 지우려 함' })
  async save(@Body() dto: SaveInteriorTourCategoriesDto): Promise<InteriorTourCategoryResponseDto[]> {
    return this.interiorToursService.saveCategories(dto.items, dto.knownIds);
  }
}
