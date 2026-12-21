import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard, PermissionGuard, RequirePermission, User } from '@app/authorization';
import type { LedgerGrammar } from '../domain/ledger-grammar';
import type { LedgerQuestionOutcome } from '../ledger-question.manager';
import type { LedgerQuestionDetail, LedgerQuestionItem } from '../ledger-question.reader';
import { LedgerQueryService } from '../ledger-query.service';
import type { LedgerCell, LedgerMatched, LedgerResult, Scalar } from '../read-model/ledger-query.runner';
import { LedgerCellBodyDto, LedgerListBodyDto, LedgerRecordBodyDto, LedgerRunBodyDto, LedgerSpecBodyDto } from './ledger-query.dto';

/**
 * 고객 장부 질의. admin-web 프록시가 부른다 — `queries` 만 ai 앱이 부른 사람의 토큰을 그대로 실어 부른다.
 * 응답의 고객은 코드(`C-…`)나 `u:` 를 붙인 회원 id 뿐이다 — 이름·연락처는 없다.
 * 읽기지만 본문(명세)이 커서 POST 다 — `POST queries` 만 질문 기록을 적는다. `GET queries` 는 부른 사람의 기록만 읽는다.
 */
@ApiTags('Customer Ledger')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('ledger')
export class LedgerQueryController {
  constructor(private readonly service: LedgerQueryService) {}

  @RequirePermission('analytics.ledger.read')
  @Get('examples')
  @ApiOperation({ summary: '예시 질문과 그 명세 — 화면의 예시 단추가 쓴다' })
  examples(): readonly { id: string; question: string; spec: Record<string, unknown> }[] {
    return this.service.examples();
  }

  @RequirePermission('analytics.ledger.read')
  @Get('grammar')
  @ApiOperation({ summary: '식에 쓸 수 있는 칸·낱말·함수와 한도·예시 — AI 지시문의 재료' })
  grammar(): LedgerGrammar {
    return this.service.grammar();
  }

  @RequirePermission('analytics.ledger.read')
  @Post('matched')
  @HttpCode(200)
  @ApiOperation({ summary: '명세의 상품 이름 패턴에 걸린 이름들(금액 큰 순 60개까지)' })
  matched(@Body() body: LedgerSpecBodyDto): Promise<LedgerMatched> {
    return this.service.matched(body);
  }

  @RequirePermission('analytics.ledger.read')
  @Post('cell')
  @HttpCode(200)
  @ApiOperation({ summary: '격자 칸 하나의 내역 — 그 고객이 그 기간에 산 것(8개까지)' })
  cell(@Body() body: LedgerCellBodyDto): Promise<LedgerCell> {
    return this.service.cell(body);
  }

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

  @RequirePermission('analytics.ledger.read')
  @Post('queries')
  @ApiOperation({ summary: 'AI 가 쓴 답(명세나 못 담는 이유)을 판정해 내 질문 기록에 적는다 — 명세는 시험 실행한다(결과는 한 줄로 자르지만 집계는 끝까지 돌고, 보통 실행과 같은 비용 추정·시간 제한을 탄다)' })
  record(@Body() body: LedgerRecordBodyDto, @User() user?: { userId?: string }): Promise<LedgerQuestionOutcome> {
    return this.service.record({ ...body, userId: user?.userId });
  }

  @RequirePermission('analytics.ledger.read')
  @Get('queries')
  @ApiOperation({ summary: '내 질문 기록 중 시험 실행을 통과한 것(새것부터 20개)' })
  myQuestions(@User() user?: { userId?: string }): Promise<LedgerQuestionItem[]> {
    return this.service.myQuestions({ userId: user?.userId });
  }

  @RequirePermission('analytics.ledger.read')
  @Get('queries/:id')
  @ApiOperation({ summary: '내 질문 기록 하나(판정 무관) — 남의 것·없는 것은 404' })
  myQuestion(@Param('id', ParseUUIDPipe) id: string, @User() user?: { userId?: string }): Promise<LedgerQuestionDetail> {
    return this.service.myQuestion({ userId: user?.userId, id });
  }
}
