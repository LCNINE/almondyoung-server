import { Controller, Get, Param, UseFilters, Logger } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam } from '@nestjs/swagger';
import { Public, StoreRoute } from '@app/authorization';
import { PlanService } from '../services/plan.service';
import { SubscriptionExceptionFilter } from '../shared/filters/subscription-exception.filter';
import { ZodValidationPipe } from '../shared/pipes/zod-validation.pipe';
import {
  PlansListResponseDto,
  PlanDetailsResponseDto,
  TiersListResponseDto,
  TierPlansResponseDto,
  TierBenefitsResponseDto,
  ErrorResponseDto,
} from '../shared/dto/response.dto';
import { z } from 'zod';

// Zod 스키마 정의 (컨트롤러 내부에 위치)
const uuidParam = new ZodValidationPipe(z.uuid('유효하지 않은 UUID 형식입니다'));

/**
 * 플랜 및 티어 관리 컨트롤러
 */
@ApiTags('plans')
@Controller()
@UseFilters(SubscriptionExceptionFilter)
export class PlanController {
  private readonly logger = new Logger(PlanController.name);

  constructor(private readonly planService: PlanService) {}

  /**
   * 모든 활성 플랜 목록 조회
   */
  @Public()
  @Get('plans')
  @ApiOperation({
    summary: '모든 활성 플랜 목록 조회',
    description: '활성화된 모든 구독 플랜을 티어 정보와 함께 조회합니다.',
  })
  @ApiResponse({
    status: 200,
    description: '플랜 목록 조회 성공',
    type: PlansListResponseDto,
  })
  @ApiResponse({
    status: 500,
    description: '서버 오류',
    type: ErrorResponseDto,
  })
  async getAllPlans() {
    this.logger.log('모든 활성 플랜 목록 조회 요청');

    const plans = await this.planService.getAllPlans();

    this.logger.log(`✅ 플랜 목록 조회 성공: ${plans.length}건 조회됨`);

    return {
      success: true,
      data: plans,
      count: plans.length,
      meta: {
        retrievedAt: new Date().toISOString(),
        source: 'plan_list_query',
      },
    };
  }

  /**
   * 특정 플랜 상세 조회
   */
  @StoreRoute()
  @Get('plans/:planId')
  @ApiOperation({
    summary: '특정 플랜 상세 조회',
    description: '플랜 ID로 특정 플랜의 상세 정보를 티어 정보와 함께 조회합니다.',
  })
  @ApiParam({
    name: 'planId',
    description: '플랜 UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiResponse({
    status: 200,
    description: '플랜 상세 조회 성공',
    type: PlanDetailsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: '잘못된 플랜 ID',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: '플랜을 찾을 수 없음',
    type: ErrorResponseDto,
  })
  async getPlanDetails(@Param('planId', uuidParam) planId: string) {
    this.logger.log(`플랜 상세 조회 요청: ${planId}`);

    const plan = await this.planService.getPlanDetails(planId);

    this.logger.log(`✅ 플랜 상세 조회 성공: ${planId}`);

    return {
      success: true,
      data: plan,
      meta: {
        planId,
        retrievedAt: new Date().toISOString(),
        source: 'plan_detail_query',
      },
    };
  }

  /**
   * 모든 티어 목록 조회
   */
  @StoreRoute()
  @Get('tiers')
  @ApiOperation({
    summary: '모든 티어 목록 조회',
    description: '우선순위 순으로 정렬된 모든 구독 티어를 조회합니다.',
  })
  @ApiResponse({
    status: 200,
    description: '티어 목록 조회 성공',
    type: TiersListResponseDto,
  })
  @ApiResponse({
    status: 500,
    description: '서버 오류',
    type: ErrorResponseDto,
  })
  async getAllTiers() {
    this.logger.log('모든 티어 목록 조회 요청');

    const tiers = await this.planService.getAllTiers();

    this.logger.log(`✅ 티어 목록 조회 성공: ${tiers.length}건 조회됨`);

    return {
      success: true,
      data: tiers,
      count: tiers.length,
      meta: {
        retrievedAt: new Date().toISOString(),
        source: 'tier_list_query',
      },
    };
  }

  /**
   * 특정 티어의 모든 플랜 조회
   */
  @StoreRoute()
  @Get('tiers/:tierId/plans')
  @ApiOperation({
    summary: '특정 티어의 모든 플랜 조회',
    description: '티어 ID로 해당 티어에 속한 모든 활성 플랜을 조회합니다.',
  })
  @ApiParam({
    name: 'tierId',
    description: '티어 UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiResponse({
    status: 200,
    description: '티어별 플랜 조회 성공',
    type: TierPlansResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: '잘못된 티어 ID',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: '티어를 찾을 수 없음',
    type: ErrorResponseDto,
  })
  async getPlansByTier(@Param('tierId', uuidParam) tierId: string) {
    this.logger.log(`티어별 플랜 조회 요청: ${tierId}`);

    const plans = await this.planService.getPlansByTier(tierId);

    this.logger.log(`✅ 티어별 플랜 조회 성공: ${tierId} → ${plans.length}건 조회됨`);

    return {
      success: true,
      data: plans,
      count: plans.length,
      meta: {
        tierId,
        retrievedAt: new Date().toISOString(),
        source: 'tier_plans_query',
      },
    };
  }

  /**
   * 티어별 혜택 조회
   */
  @StoreRoute()
  @Get('tiers/:tierId/benefits')
  @ApiOperation({
    summary: '티어별 혜택 조회',
    description: '티어 정보와 해당 티어의 모든 플랜을 함께 조회합니다.',
  })
  @ApiParam({
    name: 'tierId',
    description: '티어 UUID',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiResponse({
    status: 200,
    description: '티어별 혜택 조회 성공',
    type: TierBenefitsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: '잘못된 티어 ID',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: '티어를 찾을 수 없음',
    type: ErrorResponseDto,
  })
  async getTierBenefits(@Param('tierId', uuidParam) tierId: string) {
    this.logger.log(`티어별 혜택 조회 요청: ${tierId}`);

    const tierWithPlans = await this.planService.getTierWithPlans(tierId);

    this.logger.log(`✅ 티어별 혜택 조회 성공: ${tierId}`);

    return {
      success: true,
      data: tierWithPlans,
      meta: {
        tierId,
        retrievedAt: new Date().toISOString(),
        source: 'tier_benefits_query',
      },
    };
  }
}
