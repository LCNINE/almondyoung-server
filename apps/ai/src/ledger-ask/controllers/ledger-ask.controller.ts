import { RequirePermission } from '@app/authorization';
import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { clientAbortSignal } from '../../assistant/lib/client-abort';
import { callerAuthHeaders } from '../../assistant/lib/multipart';
import { LedgerAskDto } from '../dto/ledger-ask.dto';
import { LedgerAskService, type LedgerAskResult } from '../services/ledger-ask.service';

/**
 * 고객 장부 질문을 명세로 옮긴다. admin-web 의 고객 장부 화면이 부른다.
 *
 * 권한은 장부를 읽는 것과 같다 — 명세를 돌리고 기록하는 analytics 를 부른 사람의 토큰으로 부르므로,
 * 여기서 더 넓은 권한을 요구해도 analytics 에서 같은 권한으로 다시 걸린다. 응답은 명세뿐이고 고객 행은 없다.
 */
@ApiTags('AI 고객 장부')
@ApiBearerAuth()
@ApiResponse({ status: 403, description: 'analytics.ledger.read 권한이 필요합니다.' })
@Controller('ledger')
export class LedgerAskController {
  constructor(private readonly service: LedgerAskService) {}

  @RequirePermission('analytics.ledger.read')
  @Post('ask')
  @HttpCode(200)
  @ApiOperation({ summary: '질문 하나를 명세로 옮겨 시험 실행·기록하고 판정을 받는다(한 번의 시도)' })
  @ApiResponse({ status: 422, description: 'AI 가 질문을 거절했다(기록하지 않는다).' })
  @ApiResponse({ status: 502, description: 'AI 호출 실패.' })
  ask(
    @Body() dto: LedgerAskDto,
    @Req() request: FastifyRequest,
    // passthrough — 신호만 얻고 응답은 Nest 가 보낸다.
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<LedgerAskResult> {
    // 브라우저가 끊으면 Anthropic 호출도 멈춘다.
    return this.service.ask(dto, { authHeaders: callerAuthHeaders(request), signal: clientAbortSignal(reply) });
  }
}
