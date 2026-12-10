import { Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  JwtAuthGuard,
  PermissionCheckpoints,
  PermissionGuard,
  PiiExport,
  PiiResponse,
  RequirePermission,
  User,
} from '@app/authorization';
import { CustomerPurchasesService } from '../customer-purchases.service';
import type {
  CustomerPurchasePage,
  CustomerPurchaseRow,
  CustomerPurchaseViewer,
} from '../customer-purchase-list.manager';
import type { CustomerPurchaseMetrics, CustomerPurchaseSummary } from '../domain/customer-purchase-metrics';
import { CustomerPurchaseFilterQueryDto, CustomerPurchaseListQueryDto } from './customer-purchase-query.dto';

type RequestUser = { roles?: string[] };

/** 고객별 누적 구매 지표. admin-web 프록시를 통해서만 호출된다. 이름·연락처는 원문 보기 권한이 없으면 가려진다. */
@ApiTags('Customer Purchases')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller()
export class CustomerPurchasesController {
  constructor(
    private readonly service: CustomerPurchasesService,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @PiiResponse({
    fields: { 'data[].username': 'name', 'data[].phoneNumber': 'phone' },
    subjects: [{ path: 'data[].userId', type: 'user' }],
  })
  @RequirePermission('customer.purchase.read')
  @Get('customer-purchases')
  @ApiOperation({ summary: '고객별 누적 구매 지표 목록 (정상 회원 중 구매 고객)' })
  list(@Query() query: CustomerPurchaseListQueryDto, @User() user?: RequestUser): Promise<CustomerPurchasePage> {
    return this.service.list(
      {
        ...this.filterOf(query),
        page: query.page ?? 1,
        limit: query.limit ?? 50,
      },
      this.viewerOf(user),
    );
  }

  @PiiResponse({
    fields: { 'rows[].username': 'name', 'rows[].phoneNumber': 'phone' },
    subjects: [{ path: 'rows[].userId', type: 'user' }],
  })
  @PiiExport()
  @RequirePermission('customer.profile.export')
  @Get('customer-purchases/export')
  @ApiOperation({ summary: '고객별 누적 구매 지표 내보내기 — 같은 필터의 전체 행' })
  async export(
    @Query() query: CustomerPurchaseFilterQueryDto,
    @User() user?: RequestUser,
  ): Promise<{ rows: CustomerPurchaseRow[] }> {
    // 내보내기 권한만 있고 구매 지표를 볼 수 없는 사람에게 파일로 지표가 나가지 않게.
    if (!this.checkpoints.check('customer.purchase_export', { roles: user?.roles ?? [] }, ['customer.purchase.read'])) {
      throw new ForbiddenException('고객 구매 지표 보기 권한이 필요합니다.');
    }
    return this.service.export(this.filterOf(query), this.viewerOf(user));
  }

  @RequirePermission('customer.purchase.read')
  @Get('customer-purchases/:userId')
  @ApiOperation({ summary: '한 고객의 누적 구매 지표 — 구매가 없으면 null' })
  detail(@Param('userId', new ParseUUIDPipe()) userId: string): Promise<CustomerPurchaseMetrics | null> {
    return this.service.detail(userId);
  }

  @RequirePermission('analytics.report.read')
  @Get('statistics/customers/purchase-summary')
  @ApiOperation({ summary: '구매 고객 전체의 재구매율·객단가·재구매 주기 중앙값' })
  summary(): Promise<CustomerPurchaseSummary> {
    return this.service.summary();
  }

  private filterOf(query: CustomerPurchaseFilterQueryDto) {
    return {
      sort: query.sort ?? 'netAmount',
      order: query.order ?? 'desc',
      q: query.q,
      minNet: query.minNet,
      maxNet: query.maxNet,
      minOrders: query.minOrders,
      repeat: query.repeat,
      minDaysSince: query.minDaysSince,
      maxDaysSince: query.maxDaysSince,
      marketingOnly: query.marketingOnly,
    };
  }

  /** 가려진 이름을 검색 결과로 알아내지 못하게, 이름 원문을 볼 수 있는 사람만 이름으로 찾는다. */
  private viewerOf(user?: RequestUser): CustomerPurchaseViewer {
    return {
      canSearchName: this.checkpoints.check('customer.purchase_name_search', { roles: user?.roles ?? [] }, [
        'customer.pii.read',
      ]),
    };
  }
}
