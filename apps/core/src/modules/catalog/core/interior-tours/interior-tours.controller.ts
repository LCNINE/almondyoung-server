import { Public, RequirePermission, User } from '@app/authorization';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CreateInteriorTourDto, InteriorTourResponseDto, ReorderInteriorToursDto, UpdateInteriorTourDto } from './dto';
import { InteriorToursService } from './interior-tours.service';

@ApiTags('Interior Tours')
@Controller('interior-tours')
export class InteriorToursController {
  constructor(private readonly interiorToursService: InteriorToursService) {}

  @RequirePermission('marketing.interior.read')
  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: '인테리어 매장 전체 목록 (관리자, 숨김 포함)' })
  @ApiResponse({ status: 200, type: [InteriorTourResponseDto] })
  async list(): Promise<InteriorTourResponseDto[]> {
    return this.interiorToursService.list();
  }

  @Public()
  @Get('public')
  @ApiOperation({ summary: '인테리어 매장 공개 목록 (스토어프론트)' })
  @ApiResponse({ status: 200, type: [InteriorTourResponseDto] })
  async listPublic(): Promise<InteriorTourResponseDto[]> {
    return this.interiorToursService.listPublic();
  }

  @Public()
  @Get('public/:id')
  @ApiOperation({ summary: '인테리어 매장 공개 단건 (스토어프론트)' })
  @ApiParam({ name: 'id', description: '매장 ID' })
  @ApiResponse({ status: 200, type: InteriorTourResponseDto })
  @ApiResponse({ status: 404, description: '숨김이거나 없는 매장' })
  async getPublic(@Param('id', ParseUUIDPipe) id: string): Promise<InteriorTourResponseDto> {
    return this.interiorToursService.getPublic(id);
  }

  @RequirePermission('marketing.interior.write')
  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: '인테리어 매장 등록 (관리자)' })
  @ApiBody({ type: CreateInteriorTourDto })
  @ApiResponse({ status: 201, type: InteriorTourResponseDto })
  async create(@Body() dto: CreateInteriorTourDto, @User() user: { userId: string }): Promise<InteriorTourResponseDto> {
    return this.interiorToursService.create(dto, user?.userId);
  }

  @RequirePermission('marketing.interior.write')
  @Put('order')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: '인테리어 매장 순서 저장 (관리자)' })
  @ApiBody({ type: ReorderInteriorToursDto })
  @ApiResponse({ status: 204 })
  async reorder(@Body() dto: ReorderInteriorToursDto): Promise<void> {
    return this.interiorToursService.reorder(dto.ids);
  }

  @RequirePermission('marketing.interior.write')
  @Put(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: '인테리어 매장 수정 (관리자)' })
  @ApiParam({ name: 'id', description: '매장 ID' })
  @ApiBody({ type: UpdateInteriorTourDto })
  @ApiResponse({ status: 200, type: InteriorTourResponseDto })
  @ApiResponse({ status: 404, description: '매장을 찾을 수 없음' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateInteriorTourDto,
    @User() user: { userId: string },
  ): Promise<InteriorTourResponseDto> {
    return this.interiorToursService.update(id, dto, user?.userId);
  }

  @RequirePermission('marketing.interior.write')
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: '인테리어 매장 삭제 (관리자, 파일은 지우지 않는다)' })
  @ApiParam({ name: 'id', description: '매장 ID' })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 404, description: '매장을 찾을 수 없음' })
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.interiorToursService.remove(id);
  }
}
