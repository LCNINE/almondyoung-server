import { Public, StoreRoute, User } from '@app/authorization';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CreateInteriorQuoteDto, InteriorQuoteFileLinkDto } from './dto';
import { InteriorQuoteManager } from './interior-quote.manager';

@ApiTags('Store - Interior Quotes')
@Controller('store/interior-quotes')
export class StoreInteriorQuotesController {
  constructor(private readonly manager: InteriorQuoteManager) {}

  @StoreRoute()
  @Post()
  @HttpCode(204)
  @ApiOperation({ summary: '인테리어 견적 신청. 저장하고 시공사에 메일로 전달한다' })
  @ApiResponse({ status: 204 })
  submit(@Body() dto: CreateInteriorQuoteDto, @User() customer: { userId: string }): Promise<void> {
    return this.manager.submit(customer.userId, dto);
  }

  @Public()
  @Get('shared/:token/files/:fileId')
  @ApiOperation({ summary: '견적 신청 메일의 자료 링크(메일에 적힌 열쇠로 연다)' })
  @ApiResponse({ status: 200, type: InteriorQuoteFileLinkDto })
  @ApiResponse({ status: 404, description: '열쇠가 틀렸거나 기한이 지남' })
  async openSharedFile(
    @Param('token') token: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ): Promise<InteriorQuoteFileLinkDto> {
    return { url: await this.manager.openSharedFile(token, fileId) };
  }
}
