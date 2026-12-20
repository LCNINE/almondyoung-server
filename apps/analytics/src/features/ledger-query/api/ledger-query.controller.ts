import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard, PermissionGuard, RequirePermission } from '@app/authorization';
import { LedgerQueryService } from '../ledger-query.service';
import type { LedgerResult, Scalar } from '../read-model/ledger-query.runner';
import { LedgerListBodyDto, LedgerRunBodyDto } from './ledger-query.dto';

/**
 * 고객 장부 질의. admin-web 프록시를 통해서만 호출된다.
 * 응답의 고객은 코드(`C-…`)나 `u:` 를 붙인 회원 id 뿐이다 — 이름·연락처는 없다.
 * 읽기지만 본문(명세)이 커서 POST 다.
 */
@ApiTags('Customer Ledger')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('ledger')
export class LedgerQueryController {
  constructor(private readonly service: LedgerQueryService) {}

  @RequirePermission('analytics.ledger.read')
  @Post('run')
  @HttpCode(200)
  @ApiOperation({ summary: '명세를 돌려 답·근거 고객(위 300)·격자 칸·추이를 받는다' })
  run(@Body() body: LedgerRunBodyDto): Promise<LedgerResult> {
    return this.service.run(body);
  }

  @RequirePermission('analytics.ledger.read')
  @Post('list')
  @HttpCode(200)
  @ApiOperation({ summary: '명세의 근거 고객 전체(10만까지)를 명단으로 받는다' })
  list(@Body() body: LedgerListBodyDto): Promise<{ columns: string[]; rows: Scalar[][] }> {
    return this.service.list(body);
  }
}
