import { Controller, Get, UseFilters } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { GlobalExceptionFilter } from '@app/shared';
import { MarketStockIssueReader } from '../services/market-stock/market-stock-issue.reader';

/** 마켓 재고 전송 문제 (#1246). 인가는 전역 가드 — 어긋남 목록 컨트롤러와 같다. */
@ApiTags('adapter-market-stock-issues')
@UseFilters(GlobalExceptionFilter)
@Controller('adapter/market-stock-issues')
export class MarketStockIssuesController {
  constructor(private readonly reader: MarketStockIssueReader) {}

  @RequirePermission('channel.account.read')
  @Get()
  @ApiOperation({ summary: '재고를 보내지 못한 마켓 상품과 이유 (보내는 채널만)' })
  async list() {
    return { data: await this.reader.list() };
  }
}
