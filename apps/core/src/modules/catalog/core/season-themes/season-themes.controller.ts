import { Public, RequirePermission, User } from '@app/authorization';
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CreateSeasonThemeDto, SeasonThemePublicDto, SeasonThemeResponseDto, UpdateSeasonThemeDto } from './dto';
import { SeasonThemesService } from './season-themes.service';

@ApiTags('Season Themes')
@Controller('season-themes')
export class SeasonThemesController {
  constructor(private readonly seasonThemesService: SeasonThemesService) {}

  @RequirePermission('marketing.display.write')
  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: '시즌 테마 생성 (관리자)' })
  @ApiBody({ type: CreateSeasonThemeDto })
  @ApiResponse({ status: 201, type: SeasonThemeResponseDto })
  @ApiResponse({ status: 409, description: '켜져 있는 다른 테마와 기간이 겹침' })
  async create(@Body() dto: CreateSeasonThemeDto, @User() user: { userId: string }): Promise<SeasonThemeResponseDto> {
    return this.seasonThemesService.create(dto, user?.userId);
  }

  @RequirePermission('marketing.display.read')
  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: '시즌 테마 목록 조회 (관리자)' })
  @ApiResponse({ status: 200, type: [SeasonThemeResponseDto] })
  async list(): Promise<SeasonThemeResponseDto[]> {
    return this.seasonThemesService.list();
  }

  @Public()
  @Get('public')
  @ApiOperation({
    summary: '지금 보여 줄 시즌 테마 조회 (스토어프론트)',
    description: '활성 + 게시기간 내 테마. 기간이 겹칠 수 없어 0개 아니면 1개입니다.',
  })
  @ApiResponse({ status: 200, type: [SeasonThemePublicDto] })
  async listPublic(): Promise<SeasonThemePublicDto[]> {
    return this.seasonThemesService.listPublic();
  }

  @RequirePermission('marketing.display.write')
  @Put(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: '시즌 테마 수정 (관리자)' })
  @ApiParam({ name: 'id', description: '테마 ID' })
  @ApiBody({ type: UpdateSeasonThemeDto })
  @ApiResponse({ status: 200, type: SeasonThemeResponseDto })
  @ApiResponse({ status: 404, description: '테마를 찾을 수 없음' })
  @ApiResponse({ status: 409, description: '켜져 있는 다른 테마와 기간이 겹침' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSeasonThemeDto,
    @User() user: { userId: string },
  ): Promise<SeasonThemeResponseDto> {
    return this.seasonThemesService.update(id, dto, user?.userId);
  }

  @RequirePermission('marketing.display.write')
  @Delete(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: '시즌 테마 삭제 (관리자, Soft Delete)' })
  @ApiParam({ name: 'id', description: '테마 ID' })
  @ApiResponse({ status: 200, description: '삭제 성공' })
  @ApiResponse({ status: 404, description: '테마를 찾을 수 없음' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @User() user: { userId: string }): Promise<{ message: string }> {
    await this.seasonThemesService.remove(id, user?.userId);

    return { message: 'Season theme deleted successfully' };
  }
}
