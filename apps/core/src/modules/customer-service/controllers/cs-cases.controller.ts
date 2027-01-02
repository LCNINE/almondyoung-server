import {
  Body,
  Controller,
  DefaultValuePipe,
  ForbiddenException,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { User, RequirePermission, PiiResponse, PermissionCheckpoints } from '@app/authorization';
import { CreateBusinessLinkDto } from '../../sales-order/dto/create-business-link.dto';
import {
  AssignCsCaseDto,
  CreateCsCaseDto,
  CsCaseResponseDto,
  CsCaseSummaryResponseDto,
  SearchCsCasesQueryDto,
  SearchCsCasesResponseDto,
  UpdateCsCaseStatusDto,
} from '../dto';
import { CsCasesService, type CsCaseListState } from '../services/cs-cases.service';
import { CsCaseSearchService } from '../services/cs-case-search.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: readonly string[] } | undefined;
const CS_CASE_LIST_STATES = { unresolved: 'unresolved', closed: 'closed' } as const;

@ApiTags('CS Cases')
@ApiBearerAuth()
@Controller('cs-cases')
export class CsCasesController {
  constructor(
    private readonly service: CsCasesService,
    private readonly checkpoints: PermissionCheckpoints,
    private readonly searchService: CsCaseSearchService,
  ) {}

  @PiiResponse({
    fields: {
      customerName: 'name',
      subject: 'text',
      description: 'text',
      metadata: 'redact',
    },
    subjects: [
      { path: 'id', type: 'cs_case' },
      { path: 'customerId', type: 'user' },
    ],
  })
  @RequirePermission('cs.inquiry.write')
  @Post()
  @ApiOperation({ summary: 'CS Case 생성' })
  @ApiResponse({ status: 201, type: CsCaseSummaryResponseDto })
  create(@Body() dto: CreateCsCaseDto, @User() user: AuthenticatedUser) {
    return this.service.create(dto, this.getUserId(user));
  }

  @PiiResponse({
    fields: {
      '[].customerName': 'name',
      '[].subject': 'text',
      '[].description': 'text',
      '[].metadata': 'redact',
    },
    subjects: [
      { path: '[].id', type: 'cs_case' },
      { path: '[].customerId', type: 'user' },
    ],
  })
  @RequirePermission('cs.inquiry.read')
  @Get()
  @ApiOperation({ summary: 'CS Case 목록 조회' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'state', required: false, enum: Object.values(CS_CASE_LIST_STATES) })
  @ApiResponse({ status: 200, type: [CsCaseSummaryResponseDto] })
  list(
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('state', new ParseEnumPipe(CS_CASE_LIST_STATES, { optional: true })) state?: CsCaseListState,
  ) {
    return this.service.list({ limit, state });
  }

  @PiiResponse({
    fields: {
      'data[].customerName': 'name',
      'data[].subject': 'text',
      'data[].description': 'text',
      'data[].metadata': 'redact',
    },
    subjects: [
      { path: 'data[].id', type: 'cs_case' },
      { path: 'data[].customerId', type: 'user' },
    ],
  })
  @RequirePermission('cs.inquiry.read')
  @Get('search')
  @ApiOperation({ summary: 'CS Case 전체 검색' })
  @ApiResponse({ status: 200, type: SearchCsCasesResponseDto })
  search(@Query() query: SearchCsCasesQueryDto, @User() user: AuthenticatedUser) {
    const orderLinksAvailable = this.checkpoints.check('cs_case.order_link', { roles: user?.roles ?? [] }, [
      'order.order.read',
    ]);

    return this.searchService.search(query, orderLinksAvailable);
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      subject: 'text',
      description: 'text',
      metadata: 'redact',
      'timeline[].body': 'text',
    },
    subjects: [
      { path: 'id', type: 'cs_case' },
      { path: 'customerId', type: 'user' },
    ],
    reveal: true,
  })
  @RequirePermission('cs.inquiry.read')
  @Get(':id')
  @ApiOperation({ summary: 'CS Case 단건 조회(타임라인 포함)' })
  @ApiParam({ name: 'id' })
  @ApiResponse({ status: 200, type: CsCaseResponseDto })
  getOne(@Param('id') id: string) {
    return this.service.getOne(id);
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      subject: 'text',
      description: 'text',
      metadata: 'redact',
    },
    subjects: [
      { path: 'id', type: 'cs_case' },
      { path: 'customerId', type: 'user' },
    ],
  })
  @RequirePermission('cs.inquiry.write')
  @Patch(':id/status')
  @ApiOperation({ summary: 'CS Case 상태 변경(재오픈 포함)' })
  @ApiParam({ name: 'id' })
  @ApiResponse({ status: 200, type: CsCaseSummaryResponseDto })
  updateStatus(@Param('id') id: string, @Body() dto: UpdateCsCaseStatusDto, @User() user: AuthenticatedUser) {
    return this.service.updateStatus(id, dto.status, this.getUserId(user));
  }

  @PiiResponse({
    fields: {
      customerName: 'name',
      subject: 'text',
      description: 'text',
      metadata: 'redact',
    },
    subjects: [
      { path: 'id', type: 'cs_case' },
      { path: 'customerId', type: 'user' },
    ],
  })
  @RequirePermission('cs.inquiry.write')
  @Patch(':id/assignee')
  @ApiOperation({ summary: 'CS Case 담당자 배정/해제' })
  @ApiParam({ name: 'id' })
  @ApiResponse({ status: 200, type: CsCaseSummaryResponseDto })
  assign(@Param('id') id: string, @Body() dto: AssignCsCaseDto, @User() user: AuthenticatedUser) {
    return this.service.assign(id, dto.assigneeId, this.getUserId(user));
  }

  @RequirePermission('cs.inquiry.write')
  @Post(':id/business-links')
  @ApiOperation({ summary: 'CS Case 업무 연결 생성' })
  @ApiParam({ name: 'id' })
  createBusinessLink(@Param('id') id: string, @Body() dto: CreateBusinessLinkDto, @User() user: AuthenticatedUser) {
    const sourceType = dto.source?.type ?? 'cs_case';
    const targetType = dto.target?.type;
    const csOrderPair =
      (sourceType === 'cs_case' && targetType === 'sales_order') ||
      (sourceType === 'sales_order' && targetType === 'cs_case');
    if (
      csOrderPair &&
      !this.checkpoints.check('cs_case.order_link', { roles: user?.roles ?? [] }, ['order.order.read'])
    ) {
      throw new ForbiddenException('Order read permission is required');
    }

    return this.service.createBusinessLink(id, dto, undefined, this.getUserId(user));
  }

  private getUserId(user: AuthenticatedUser): string | undefined {
    return user?.id ?? user?.userId ?? user?.sub;
  }
}
