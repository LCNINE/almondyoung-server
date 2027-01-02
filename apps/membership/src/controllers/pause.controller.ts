import {
  Controller,
  Post,
  Get,
  Body,
  UseFilters,
  UseGuards,
  HttpCode,
  HttpStatus,
  Req,
  HttpException,
  Logger,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiSecurity, ApiBody } from '@nestjs/swagger';
import { PauseService } from '../services/pause.service';
import { SubscriptionExceptionFilter } from '../shared/filters/subscription-exception.filter';
import { ZodValidationPipe } from '../shared/pipes/zod-validation.pipe';
import {
  PauseSubscriptionRequestSchema,
  PauseSubscriptionRequest,
  ResumeSubscriptionRequestSchema,
  ResumeSubscriptionRequest,
} from '../shared/schemas';

import { PauseHistoryResponseDto, PauseOperationResponseDto, ErrorResponseDto } from '../shared/dto/response.dto';
import { PauseSubscriptionRequestDto, ResumeSubscriptionRequestDto } from '../shared/dto/request.dto';
import { FastifyRequest } from 'fastify';
import { JwtAuthGuard, User, StoreRoute } from '@app/authorization';
/**
 * 일시정지 관리 컨트롤러
 * 인증: JwtAuthGuard(= AuthGuard('jwt')) 적용.
 */
@ApiTags('pause')
@Controller('pause')
@UseFilters(SubscriptionExceptionFilter)
export class PauseController {
  private readonly logger = new Logger(PauseController.name);

  constructor(private readonly pauseService: PauseService) {}

  /**
   * 구독 일시정지
   */
  @StoreRoute()
  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '구독 일시정지',
    description: '지정된 기간 동안 구독을 일시정지합니다.',
  })
  @ApiBody({ type: PauseSubscriptionRequestDto })
  @ApiResponse({
    status: 200,
    description: '구독 일시정지 성공',
    type: PauseOperationResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: '잘못된 일시정지 요청',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: '일시정지할 활성 구독을 찾을 수 없음',
    type: ErrorResponseDto,
  })
  @UseGuards(JwtAuthGuard)
  async pauseSubscription(
    @User() user: { userId: string; email?: string },
    @Body(new ZodValidationPipe(PauseSubscriptionRequestSchema))
    pauseDto: PauseSubscriptionRequest,
  ) {
    const userId = user?.userId;
    const email = user?.email;
    this.logger.log(`구독 일시정지 요청: ${userId}`);

    if (!userId) {
      throw new HttpException('userId가 필요합니다.', HttpStatus.BAD_REQUEST);
    }
    if (!email) {
      throw new HttpException('email이 필요합니다.', HttpStatus.BAD_REQUEST);
    }

    const result = await this.pauseService.pauseSubscription(
      userId,
      email,
      new Date(pauseDto.startDate),
      new Date(pauseDto.endDate),
      pauseDto.reason,
    );

    this.logger.log(`✅ 구독 일시정지 성공: ${userId}`);

    return {
      success: true,
      data: result,
      meta: {
        userId,
        action: 'pause_subscription',
        startDate: pauseDto.startDate,
        endDate: pauseDto.endDate,
        processedAt: new Date().toISOString(),
      },
    };
  }

  /**
   * 구독 재개
   */
  @StoreRoute()
  @Post('resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '구독 재개',
    description: '일시정지된 구독을 재개합니다.',
  })
  @ApiSecurity('dev-user-id')
  @ApiBody({ type: ResumeSubscriptionRequestDto })
  @ApiResponse({
    status: 200,
    description: '구독 재개 성공',
    type: PauseOperationResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: '잘못된 재개 요청',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: '재개할 일시정지된 구독을 찾을 수 없음',
    type: ErrorResponseDto,
  })
  @UseGuards(JwtAuthGuard)
  async resumeSubscription(
    @User() user: { userId: string; email?: string },
    // 참고: resumeRequest DTO는 현재 사용되지 않지만, Zod 유효성 검사를 위해 유지합니다.
    @Body(new ZodValidationPipe(ResumeSubscriptionRequestSchema))
    resumeRequest: ResumeSubscriptionRequest,
  ) {
    const userId = user?.userId;
    const email = user?.email;
    this.logger.log(`구독 재개 요청: ${userId}`);

    if (!userId) {
      throw new HttpException('userId가 필요합니다.', HttpStatus.BAD_REQUEST);
    }
    if (!email) {
      throw new HttpException('email이 필요합니다.', HttpStatus.BAD_REQUEST);
    }

    const result = await this.pauseService.resumeSubscription(userId, email);

    this.logger.log(`✅ 구독 재개 성공: ${userId}`);

    return {
      success: true,
      data: result,
      meta: {
        userId,
        action: 'resume_subscription',
        processedAt: new Date().toISOString(),
      },
    };
  }

  /**
   * 일시정지 이력 조회
   */
  @StoreRoute()
  @Get('history')
  @ApiOperation({
    summary: '일시정지 이력 조회',
    description: '사용자의 모든 일시정지 이력을 조회합니다.',
  })
  @ApiSecurity('dev-user-id')
  @ApiResponse({
    status: 200,
    description: '일시정지 이력 조회 성공',
    type: PauseHistoryResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: '일시정지 이력을 찾을 수 없음',
    type: ErrorResponseDto,
  })
  @UseGuards(JwtAuthGuard)
  async getPauseHistory(@User('userId') userId: string) {
    this.logger.log(`일시정지 이력 조회 요청: ${userId}`);

    const history = await this.pauseService.getPauseHistory(userId);

    this.logger.log(`✅ 일시정지 이력 조회 성공: ${userId} → ${history.length}건`);

    return {
      success: true,
      data: history,
      count: history.length,
      meta: {
        userId,
        action: 'get_pause_history',
        retrievedAt: new Date().toISOString(),
      },
    };
  }
}
