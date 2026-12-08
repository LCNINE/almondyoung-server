import { RequirePermission } from '@app/authorization';
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { InteriorTourContactResponseDto, SaveInteriorTourContactDto } from './dto';
import { InteriorToursService } from './interior-tours.service';

@ApiTags('Interior Tours')
@ApiBearerAuth()
@Controller('interior-tour-contacts')
export class InteriorTourContactsController {
  constructor(private readonly interiorToursService: InteriorToursService) {}

  @RequirePermission('marketing.interior.read')
  @Get()
  @ApiOperation({ summary: '인테리어 상담 연락처 목록 (매장 수 포함)' })
  @ApiResponse({ status: 200, type: [InteriorTourContactResponseDto] })
  async list(): Promise<InteriorTourContactResponseDto[]> {
    return this.interiorToursService.listContacts();
  }

  @RequirePermission('marketing.interior.write')
  @Post()
  @ApiOperation({ summary: '인테리어 상담 연락처 등록' })
  @ApiBody({ type: SaveInteriorTourContactDto })
  @ApiResponse({ status: 201, type: InteriorTourContactResponseDto })
  @ApiResponse({ status: 409, description: '같은 번호의 연락처가 있음' })
  async create(@Body() dto: SaveInteriorTourContactDto): Promise<InteriorTourContactResponseDto> {
    return this.interiorToursService.createContact(dto);
  }

  @RequirePermission('marketing.interior.write')
  @Put(':id')
  @ApiOperation({ summary: '인테리어 상담 연락처 수정 (이 연락처를 쓰는 매장 전부에 반영)' })
  @ApiParam({ name: 'id', description: '연락처 ID' })
  @ApiBody({ type: SaveInteriorTourContactDto })
  @ApiResponse({ status: 200, type: InteriorTourContactResponseDto })
  @ApiResponse({ status: 404, description: '연락처를 찾을 수 없음' })
  @ApiResponse({ status: 409, description: '같은 번호의 연락처가 있음' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveInteriorTourContactDto,
  ): Promise<InteriorTourContactResponseDto> {
    return this.interiorToursService.updateContact(id, dto);
  }
}
