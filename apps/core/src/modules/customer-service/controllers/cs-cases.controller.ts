import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { User, RequirePermission, PiiResponse } from '@app/authorization';
import { CreateBusinessLinkDto } from '../../sales-order/dto/create-business-link.dto';
import {
  AssignCsCaseDto,
  CreateCsCaseDto,
  CsCaseResponseDto,
  CsCaseSummaryResponseDto,
  UpdateCsCaseStatusDto,
} from '../dto';
import { CsCasesService, type CsCaseListState } from '../services/cs-cases.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string } | undefined;
const CS_CASE_LIST_STATES = { unresolved: 'unresolved', closed: 'closed' } as const;

@ApiTags('CS Cases')
@ApiBearerAuth()
@Controller('cs-cases')
export class CsCasesController {
  constructor(private readonly service: CsCasesService) {}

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
  createBusinessLink(@Param('id') id: string, @Body() dto: CreateBusinessLinkDto) {
    return this.service.createBusinessLink(id, dto);
  }

  private getUserId(user: AuthenticatedUser): string | undefined {
    return user?.id ?? user?.userId ?? user?.sub;
  }
}
