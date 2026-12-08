import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, PermissionGuard, RequirePermission, User } from '@app/authorization';
import {
  DictionaryEntryDto,
  DictionaryPreviewRowDto,
  ListDictionaryQueryDto,
  PreviewDictionaryQueryDto,
  UpsertDictionaryEntryDto,
} from '../dto/admin-dictionary.dto';
import { SearchDictionaryAdminService } from './search-dictionary-admin.service';

/** 검색어를 다른 말로 풀어 찾는 사전 관리. admin-web 프록시를 통해서만 호출된다. */
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('search/admin/dictionary')
export class AdminDictionaryController {
  constructor(private readonly service: SearchDictionaryAdminService) {}

  @RequirePermission('analytics.report.read')
  @Get()
  list(@Query() query: ListDictionaryQueryDto): Promise<DictionaryEntryDto[]> {
    return this.service.list(query.status);
  }

  // :id 라우트보다 위에 둔다.
  @RequirePermission('analytics.report.read')
  @Get('preview')
  preview(@Query() query: PreviewDictionaryQueryDto): Promise<DictionaryPreviewRowDto[]> {
    return this.service.preview(query.terms);
  }

  @RequirePermission('analytics.dictionary.write')
  @Post()
  create(@Body() dto: UpsertDictionaryEntryDto, @User() user: { userId: string }): Promise<DictionaryEntryDto> {
    return this.service.create(dto, user.userId);
  }

  @RequirePermission('analytics.dictionary.write')
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpsertDictionaryEntryDto,
    @User() user: { userId: string },
  ): Promise<DictionaryEntryDto> {
    return this.service.update(id, dto, user.userId);
  }

  @RequirePermission('analytics.dictionary.write')
  @HttpCode(204)
  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.service.remove(id);
  }
}
