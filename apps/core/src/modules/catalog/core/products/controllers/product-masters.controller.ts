import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpException,
  HttpStatus,
  HttpCode,
} from '@nestjs/common';
import { Public, User, RequirePermission } from '@app/authorization';
import { BadRequestError } from '@app/shared';
import { DateMapper } from '../../../common/mappers';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiQuery, ApiBody } from '@nestjs/swagger';
import { ProductMastersService } from '../services/product-masters.service';
import { ProductVersionsService } from '../services/product-versions.service';
import { ProductCopyService } from '../services/product-copy.service';
import { CopyMasterDto } from '../dto/masters/copy-master.dto';
import {
  MasterProductWithPrimaryVersionDto,
  ProductDto,
  ProductSummaryDto,
} from '../dto/products/product-response.dto';
import { ProductMapper } from '../mappers/product.mapper';
import { DbService, InjectDb } from '@app/db';
import { PimSchema } from '../../../schema/catalog.schema';
import { PaginatedResponseDto } from '../../../common/dto';
import { ApiOkResponsePaginated } from '../../../common/decorators';
import { ProductMasterMapper } from '../mappers';
import { ListProductMastersQueryDto } from '../dto/list-product-masters-query.dto';
import { MasterSelectionResponseDto } from '../dto/master-selection-response.dto';
import { MAX_BULK_PRODUCTS } from '../../../operations/bulk/dto/bulk-operations.dto';

@ApiTags('Product Masters')
@Controller('masters')
export class ProductMastersController {
  constructor(
    @InjectDb() private readonly dbService: DbService<PimSchema>,
    private readonly productMastersService: ProductMastersService,
    private readonly productVersionsService: ProductVersionsService,
    private readonly productCopyService: ProductCopyService,
  ) {}

  @RequirePermission('catalog.product.write')
  @Post()
  @ApiOperation({
    summary: '제품 마스터 생성',
    description: `
      새로운 판매 상품을 생성합니다 (Master + 첫 번째 Draft 버전).
      모든 필드는 선택사항이며, 생성 후 수정 가능합니다.
      
      워크플로우:
      1. POST /masters {} - Master + Draft v1 생성 (name: "새 상품", 기본 variant 1개)
      2. PUT /masters/:masterId/versions/:versionId { name, description, ... } - Draft 수정
      3. PUT /masters/:masterId/versions/:versionId { optionDiff: { add: [...] } } - 옵션 추가
      4. PUT /products/:masterId/pricing { ... } - 가격 정책 설정
      5. PATCH /masters/:masterId/versions/:versionId/publish - Draft → Active
      
      **출력:** Master ID, Version ID, Version 번호 등을 포함한 응답
    `,
  })
  @ApiResponse({
    status: 201,
    description: '제품 마스터 생성 성공',
    type: ProductDto,
  })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async createMaster(@User() user: { userId: string }): Promise<ProductDto> {
    try {
      const master = await this.productMastersService.createMaster(user.userId);
      return ProductMapper.toDto(master, []);
    } catch (error) {
      console.error('Create master error:', error);
      throw new HttpException(`Failed to create master: ${error.message}`, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  @RequirePermission('catalog.product.read')
  @Get()
  @ApiOperation({
    summary: '상품 목록 조회',
    description: `
      상품 목록을 필터링 및 페이지네이션과 함께 조회합니다.

      **조회 모드**:
      - active: 공개된 상품만 (기본값)
      - active-or-inactive: 공개 우선, 없으면 최신 비공개 상품
      - all: 공개 우선 → 최신 비공개 → 최신 draft (작성 중인 상품 포함)

      **기본값**:
      - mode: 'active'
      - limit: 15
      - deleted: false

      각 항목은 상품의 요약 정보를 포함합니다.
    `,
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: String,
    description: '페이지 번호 (기본값: 1)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: String,
    description: '페이지 당 아이템 수 (기본값: 15, 최대: 100)',
  })
  @ApiQuery({
    name: 'categoryId',
    required: false,
    type: String,
    description: '카테고리 ID 필터 (하위 카테고리 포함)',
  })
  @ApiQuery({
    name: 'brand',
    required: false,
    type: String,
    description: '브랜드 필터 (부분 일치)',
  })
  @ApiQuery({
    name: 'q',
    required: false,
    type: String,
    description: '상품명 검색 키워드 (부분 일치)',
  })
  @ApiQuery({
    name: 'mode',
    required: false,
    type: String,
    enum: ['active', 'active-or-inactive', 'all'],
    description:
      '조회 모드: active(active 버전만), active-or-inactive(active 우선, 없으면 최신 inactive), all(draft만 있는 상품 포함). 기본값: active',
  })
  @ApiQuery({
    name: 'deleted',
    required: false,
    type: String,
    description: '삭제된 상품 포함 여부 (기본값: false)',
  })
  @ApiQuery({
    name: 'ids',
    required: false,
    type: String,
    description: 'master ID 목록 (UUID 콤마 구분, 예: id1,id2,id3). 지정 시 페이지네이션 무시하고 일치 항목만 반환',
  })
  @ApiQuery({
    name: 'productType',
    required: false,
    enum: ['regular_sale', 'limited_edition'],
    description: '상품 유형',
  })
  @ApiQuery({
    name: 'createdBy',
    required: false,
    type: String,
    description: '등록자 UUID. product_masters.createdBy 기준',
  })
  @ApiQuery({
    name: 'supplierId',
    required: false,
    type: String,
    description: '공급처 UUID. 콤마로 여러 개(다중 선택) 지정 가능. product_master_versions.supplierId 기준',
  })
  @ApiQuery({
    name: 'createdFrom',
    required: false,
    type: String,
    description: '등록일 시작(ISO). product_masters.createdAt 기준',
  })
  @ApiQuery({ name: 'createdTo', required: false, type: String, description: '등록일 종료(ISO)' })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['createdAt', 'name', 'updatedAt'],
    description: '정렬 기준 (기본 createdAt)',
  })
  @ApiQuery({ name: 'order', required: false, enum: ['asc', 'desc'], description: '정렬 방향 (기본 desc)' })
  @ApiQuery({
    name: 'stock',
    required: false,
    enum: ['all', 'in_stock', 'partial', 'sold_out'],
    description: '품절 상태 필터. in_stock=판매가능, partial=부분품절, sold_out=전체품절. all/미지정=필터 없음.',
  })
  @ApiQuery({
    name: 'skuLink',
    required: false,
    enum: ['all', 'linked', 'unlinked', 'void'],
    description: 'SKU 연결 필터. unlinked=연결 안 된 품목이 있음, linked=모두 연결됨, void=전부 재고 안 씀.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['active', 'inactive', 'draft'],
    description: '상품 버전 판매 상태 필터. inactive/draft 는 목록 범위를 자동 보정한다.',
  })
  @ApiOkResponsePaginated(ProductSummaryDto, {
    description: '상품 목록 조회 성공',
  })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async getMasters(@Query() query: ListProductMastersQueryDto): Promise<PaginatedResponseDto<ProductSummaryDto>> {
    const keyword = (query.q ?? query.name)?.trim() || undefined;

    const filters = {
      page: query.page,
      limit: query.limit,
      categoryId: query.categoryId,
      brand: query.brand,
      name: keyword,
      mode:
        query.mode ??
        (query.status === 'inactive' ? 'active-or-inactive' : query.status === 'draft' ? 'all' : undefined),
      status: query.status,
      productType: query.productType,
      createdBy: query.createdBy,
      supplierId: query.supplierId,
      createdFrom: query.createdFrom,
      createdTo: query.createdTo,
      sort: query.sort,
      order: query.order,
      stock: query.stock,
      skuLink: query.skuLink,
      deleted: query.deleted ?? false,
      ids: query.ids && query.ids.length > 0 ? query.ids : undefined,
    };

    const result = await this.productMastersService.getMasters(filters);

    return {
      data: result.data.map((item) => ProductMasterMapper.toProductSummary({ ...item.product, ...item.aggregate })),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  @RequirePermission('catalog.product.read')
  @Get('selection')
  @ApiOperation({
    summary: '필터 결과 전체 선택 목록',
    description: `
      GET /masters 와 **완전히 같은 필터**로, 걸린 상품 전량의 id 와 정책 플래그를 반환합니다.
      page/limit 은 무시하고 언제나 전량을 줍니다.

      일괄 수정 대상을 화면에서 한 번에 고르기 위한 용도이며, 결과가 ${MAX_BULK_PRODUCTS}건을
      넘으면 400 입니다.
    `,
  })
  @ApiResponse({ status: 200, description: '조회 성공', type: MasterSelectionResponseDto })
  @ApiResponse({ status: 400, description: `결과가 ${MAX_BULK_PRODUCTS}건을 초과` })
  async getMasterSelection(@Query() query: ListProductMastersQueryDto): Promise<MasterSelectionResponseDto> {
    const keyword = (query.q ?? query.name)?.trim() || undefined;

    const { items, total } = await this.productMastersService.getMasterSelection({
      categoryId: query.categoryId,
      brand: query.brand,
      name: keyword,
      mode:
        query.mode ??
        (query.status === 'inactive' ? 'active-or-inactive' : query.status === 'draft' ? 'all' : undefined),
      status: query.status,
      productType: query.productType,
      createdBy: query.createdBy,
      supplierId: query.supplierId,
      createdFrom: query.createdFrom,
      createdTo: query.createdTo,
      stock: query.stock,
      skuLink: query.skuLink,
      deleted: query.deleted ?? false,
      ids: query.ids && query.ids.length > 0 ? query.ids : undefined,
    });

    if (total > MAX_BULK_PRODUCTS) {
      throw new BadRequestError('선택 가능한 범위를 넘었습니다. 필터를 좁혀주세요.');
    }

    return { items, total };
  }

  @RequirePermission('catalog.product.read')
  @Get('deleted')
  @ApiOperation({
    summary: '삭제된 제품 마스터 목록 조회',
    description: '소프트 삭제된 제품 마스터 목록을 조회합니다.',
  })
  @ApiResponse({
    status: 200,
    description: '삭제된 제품 마스터 목록 조회 성공',
    type: [MasterProductWithPrimaryVersionDto],
  })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async getDeleted(): Promise<MasterProductWithPrimaryVersionDto[]> {
    const deleted = await this.productMastersService.findDeleted();
    return deleted;
  }

  @Get(':id')
  @Public()
  @ApiOperation({
    summary: '제품 마스터 상세 조회 (Active 버전)',
    description: `
      Master ID를 받아 해당 Master의 active 버전 상세 정보를 조회합니다.
      이미지, 옵션 그룹, Variant, 채널 제품 정보를 포함합니다.
      
      **입력:** Master ID (product_masters.id)
      **출력:** Active 버전의 상세 정보
    `,
  })
  @ApiParam({
    name: 'id',
    description: 'Master ID - active 버전을 자동으로 조회합니다',
  })
  @ApiResponse({
    status: 200,
    description: '제품 마스터 상세 조회 성공',
    type: ProductDto,
  })
  @ApiResponse({ status: 404, description: '제품 마스터를 찾을 수 없음' })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async getMasterDetail(@Param('id') id: string) {
    const masterDetail = await this.productMastersService.getMasterDetail(id);

    if (!masterDetail) {
      throw new HttpException('Master not found', HttpStatus.NOT_FOUND);
    }

    // 이미지 정보를 포함한 응답 반환
    return masterDetail;
  }

  @RequirePermission('catalog.product.write')
  @Post(':masterId/copy')
  @ApiOperation({
    summary: '상품 복사해서 새 상품 초안 만들기',
    description:
      '고른 버전(없으면 active, 그것도 없으면 가장 최근 버전)을 새 상품의 draft 로 복사한다. 옵션·품목은 새로 만들고 품목 코드·품번·재고 연결·채널 등록은 복사하지 않는다.',
  })
  @ApiParam({ name: 'masterId', description: '복사할 상품의 Master ID' })
  @ApiResponse({ status: 201, description: '새 상품의 draft 버전' })
  @ApiResponse({ status: 404, description: '복사할 버전을 찾을 수 없음' })
  async copyMaster(
    @Param('masterId') masterId: string,
    @Body() dto: CopyMasterDto,
    @User() user: { userId: string },
  ) {
    const version = await this.productCopyService.copy(masterId, dto.versionId, user.userId);

    return { id: version.id, masterId: version.masterId, version: version.version, name: version.name };
  }

  @RequirePermission('catalog.product.delete')
  @Delete(':masterId')
  @ApiOperation({
    summary: '제품 마스터 소프트 삭제',
    description: `
      Master ID를 받아 해당 Master를 소프트 삭제합니다.
      
      Master가 삭제되면 해당 Master의 모든 버전은 조회되지 않습니다.
      Active 버전이 있었다면 WMS에 ProductMasterDeleted 이벤트를 발행합니다.
      
      삭제된 Master는 복원이 가능합니다.
    `,
  })
  @ApiParam({
    name: 'masterId',
    description: 'Master ID (product_masters.id)',
  })
  @ApiResponse({ status: 200, description: 'Master 소프트 삭제 성공' })
  @ApiResponse({ status: 400, description: '이미 삭제된 Master' })
  @ApiResponse({ status: 404, description: 'Master를 찾을 수 없음' })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async deleteMaster(@Param('masterId') masterId: string, @User() user: { userId: string }) {
    const deleted = await this.productMastersService.deleteMaster(masterId, user.userId);

    return {
      success: true,
      message: 'Master deleted successfully',
      masterId: deleted.id,
      deletedAt: DateMapper.toNullableString(deleted.deletedAt),
    };
  }

  @RequirePermission('catalog.product.delete')
  @Post(':masterId/restore')
  @HttpCode(200)
  @ApiOperation({
    summary: '제품 마스터 복원',
    description: '소프트 삭제된 Master를 복원합니다.',
  })
  @ApiParam({
    name: 'masterId',
    description: 'Master ID (product_masters.id)',
  })
  @ApiResponse({ status: 200, description: 'Master 복원 성공' })
  @ApiResponse({ status: 400, description: 'Master가 삭제되지 않았음' })
  @ApiResponse({ status: 404, description: 'Master를 찾을 수 없음' })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async restore(@Param('masterId') masterId: string, @User() user: { userId: string }) {
    const restored = await this.productMastersService.restoreMaster(masterId, user.userId);

    return {
      success: true,
      message: 'Master restored successfully',
      masterId: restored.id,
    };
  }

  @RequirePermission('catalog.product.write')
  @Patch(':masterId/membership-price-visibility')
  @ApiOperation({
    summary: '멤버십가 공개 제한 변경',
    description:
      'draft 없이 active 버전의 hideMembershipPriceForNonMembers를 직접 수정합니다. 채널 어댑터를 통해 Medusa에 즉시 반영됩니다.',
  })
  @ApiParam({ name: 'masterId', description: 'Master ID' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { hideMembershipPriceForNonMembers: { type: 'boolean' } },
      required: ['hideMembershipPriceForNonMembers'],
    },
  })
  @ApiResponse({ status: 200, description: '성공' })
  @ApiResponse({ status: 404, description: 'Active 버전 없음' })
  async updateMembershipPriceVisibility(
    @Param('masterId') masterId: string,
    @Body() body: { hideMembershipPriceForNonMembers: boolean },
    @User() user: { userId: string },
  ) {
    await this.productVersionsService.updateMembershipPriceVisibility(
      masterId,
      body.hideMembershipPriceForNonMembers,
      user.userId,
    );
    return {
      success: true,
      masterId,
      hideMembershipPriceForNonMembers: body.hideMembershipPriceForNonMembers,
      isMembershipOnly: body.hideMembershipPriceForNonMembers,
    };
  }

  @RequirePermission('catalog.product.write')
  @Patch(':masterId/membership-visibility')
  @ApiOperation({
    summary: 'Deprecated: 멤버십가 공개 제한 변경',
    description:
      'Deprecated legacy alias입니다. hideMembershipPriceForNonMembers 대신 isMembershipOnly를 받아 같은 active 직접 업데이트를 수행합니다.',
    deprecated: true,
  })
  @ApiParam({ name: 'masterId', description: 'Master ID' })
  @ApiBody({
    schema: { type: 'object', properties: { isMembershipOnly: { type: 'boolean' } }, required: ['isMembershipOnly'] },
  })
  @ApiResponse({ status: 200, description: '성공' })
  @ApiResponse({ status: 404, description: 'Active 버전 없음' })
  async updateMembershipVisibility(
    @Param('masterId') masterId: string,
    @Body() body: { isMembershipOnly: boolean },
    @User() user: { userId: string },
  ) {
    await this.productVersionsService.updateMembershipPriceVisibility(masterId, body.isMembershipOnly, user.userId);
    return {
      success: true,
      masterId,
      hideMembershipPriceForNonMembers: body.isMembershipOnly,
      isMembershipOnly: body.isMembershipOnly,
    };
  }

  @RequirePermission('catalog.product.write')
  @Patch(':masterId/members-only-visibility')
  @ApiOperation({
    summary: '멤버십 회원 전용 노출 변경',
    description:
      'draft 없이 active 버전의 isVisibleToMembersOnly를 직접 수정합니다. 비회원 목록/검색/상세 접근에서 숨기는 운영 노출 정책입니다.',
  })
  @ApiParam({ name: 'masterId', description: 'Master ID' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { isVisibleToMembersOnly: { type: 'boolean' } },
      required: ['isVisibleToMembersOnly'],
    },
  })
  @ApiResponse({ status: 200, description: '성공' })
  @ApiResponse({ status: 404, description: 'Active 버전 없음' })
  async updateMembersOnlyVisibility(
    @Param('masterId') masterId: string,
    @Body() body: { isVisibleToMembersOnly: boolean },
    @User() user: { userId: string },
  ) {
    await this.productVersionsService.updateMembersOnlyVisibility(masterId, body.isVisibleToMembersOnly, user.userId);
    return { success: true, masterId, isVisibleToMembersOnly: body.isVisibleToMembersOnly };
  }

  @RequirePermission('catalog.product.write')
  @Patch(':masterId/requires-membership')
  @ApiOperation({
    summary: '멤버십 전용 구매 변경',
    description:
      'draft 없이 active 버전의 구매 제약(requiresMembership)을 직접 수정합니다. 체크 시 비회원·일반회원에게는 품절로 표시되어 구매할 수 없고, 멤버십 회원만 구매할 수 있습니다. 상품 노출 자체는 제한하지 않습니다(노출 제한은 members-only-visibility).',
  })
  @ApiParam({ name: 'masterId', description: 'Master ID' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { requiresMembership: { type: 'boolean' } },
      required: ['requiresMembership'],
    },
  })
  @ApiResponse({ status: 200, description: '성공' })
  @ApiResponse({ status: 404, description: 'Active 버전 없음' })
  async updateRequiresMembership(
    @Param('masterId') masterId: string,
    @Body() body: { requiresMembership: boolean },
    @User() user: { userId: string },
  ) {
    await this.productVersionsService.updateRequiresMembership(masterId, body.requiresMembership, user.userId);
    return { success: true, masterId, requiresMembership: body.requiresMembership };
  }

  @RequirePermission('catalog.product.write')
  @Patch(':masterId/overseas')
  @ApiOperation({
    summary: '해외직구 여부 변경',
    description:
      'draft 없이 active 버전의 isOverseas를 직접 수정합니다. 체크 시 주문 단계에서 개인통관고유부호 입력이 필수가 됩니다.',
  })
  @ApiParam({ name: 'masterId', description: 'Master ID' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { isOverseas: { type: 'boolean' } },
      required: ['isOverseas'],
    },
  })
  @ApiResponse({ status: 200, description: '성공' })
  @ApiResponse({ status: 404, description: 'Active 버전 없음' })
  async updateOverseas(
    @Param('masterId') masterId: string,
    @Body() body: { isOverseas: boolean },
    @User() user: { userId: string },
  ) {
    await this.productVersionsService.updateOverseas(masterId, body.isOverseas, user.userId);
    return { success: true, masterId, isOverseas: body.isOverseas };
  }

  @RequirePermission('catalog.product.write')
  @Patch(':masterId/shipping-group')
  @ApiOperation({
    summary: '배송비 그룹 변경',
    description:
      'draft 없이 active 버전의 배송비 그룹을 직접 수정합니다. null 또는 빈 문자열이면 기본 그룹이 적용됩니다. ' +
      '그룹 정의(금액·무료 기준·지역 추가비)는 Medusa 의 배송비 그룹에서 관리합니다.',
  })
  @ApiParam({ name: 'masterId', description: 'Master ID' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { shippingGroupCode: { type: 'string', nullable: true, example: 'meal' } },
      required: ['shippingGroupCode'],
    },
  })
  @ApiResponse({ status: 200, description: '성공' })
  @ApiResponse({ status: 404, description: 'Active 버전 없음' })
  async updateShippingGroup(
    @Param('masterId') masterId: string,
    @Body() body: { shippingGroupCode: string | null },
    @User() user: { userId: string },
  ) {
    await this.productVersionsService.updateExposurePolicy(
      masterId,
      { shippingGroupCode: body.shippingGroupCode ?? null },
      user.userId,
    );
    return { success: true, masterId, shippingGroupCode: body.shippingGroupCode ?? null };
  }

  @RequirePermission('catalog.product.write')
  @Patch(':masterId/unpublish')
  @ApiOperation({
    summary: '제품 마스터 비공개 처리',
    description: `
      현재 Active 상태인 버전을 Inactive로 전환하여 상품을 비공개 처리합니다.
      
      Master당 Active 버전은 최대 1개이므로, 해당 버전을 찾아서 Inactive로 전환합니다.
      비공개된 상품을 다시 공개하려면 새 Draft 버전을 만들어 publish 해야 합니다.
    `,
  })
  @ApiParam({
    name: 'masterId',
    description: 'Master ID (product_masters.id)',
  })
  @ApiResponse({ status: 200, description: '상품 비공개 처리 성공' })
  @ApiResponse({ status: 404, description: 'Master를 찾을 수 없거나 Active 버전이 없음' })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async unpublish(@Param('masterId') masterId: string, @User() user: { userId: string }) {
    await this.productVersionsService.unpublishMaster(masterId, user.userId);
    return {
      success: true,
      message: 'Master unpublished successfully',
      masterId,
    };
  }

  @RequirePermission('catalog.product.delete')
  @Delete(':id/permanent')
  @ApiOperation({
    summary: '제품 버전 영구 삭제',
    description: `
      **현재 구현:** Version ID를 받아 특정 버전을 영구 삭제합니다.
      
      **주의:** 이 작업은 되돌릴 수 없습니다.
      현재 구현은 Master ID가 아닌 Version ID를 기대합니다.
    `,
  })
  @ApiParam({
    name: 'id',
    description: 'Version ID (현재 구현에서는 Master ID가 아님)',
  })
  @ApiResponse({ status: 200, description: '제품 마스터 영구 삭제 성공' })
  @ApiResponse({ status: 404, description: '제품 마스터를 찾을 수 없음' })
  @ApiResponse({ status: 500, description: '서버 오류' })
  async hardDelete(@Param('id') id: string, @User() user: { userId: string }): Promise<{ deleted: boolean }> {
    return await this.productMastersService.hardDelete(id, user.userId);
  }

  // NOTE: Price preview and pricing strategy endpoints have been removed.
  // Use the new pricing rules API instead:
  //   - GET /products/:masterId/pricing-rules
  //   - PUT /products/:masterId/pricing-rules
  //   - POST /products/:masterId/pricing/calculate
}
