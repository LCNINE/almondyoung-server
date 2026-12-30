import { Injectable } from '@nestjs/common';
import { NotFoundError, ForbiddenError } from '@app/shared';
import {
  AuthzSubject,
  Permission,
  PERMISSION_CATALOG,
  PermissionCheckpoints,
  systemPrincipal,
} from '@app/authorization';
import { FileRepository } from '../shared/repositories/file.repository';
import {
  ALMOND_PRINT_FILE_CONTEXT_ID,
  ALMOND_TEMPLATE_FONT_CONTEXT_ID,
  ALMOND_TEMPLATE_IMAGE_CONTEXT_ID,
  ARCHIVE_PAGE_ATTACHMENT_CONTEXT_ID,
  CUSTOMER_PRINT_FILE_CONTEXT_ID,
  DIGITAL_ASSET_FILE_CONTEXT_ID,
  INBOUND_SHIPMENT_LIST_CONTEXT_ID,
  INTERIOR_QUOTE_FILE_CONTEXT_ID,
} from '../database/default-file-contexts';
import { Upload } from '../shared/types/file.types';
import { JwtPayload } from '../shared/types/jwt-payload.interface';
import { delegationOf, FileDelegate } from './service-delegation';
import { fileBelongsTo, type RequestTenantId } from '../tenancy/request-tenant';

export interface DeleteResult {
  success: boolean;
  message: string;
}

// 직원이 소유자가 아니어도 읽을 수 있는 컨텍스트와, 그 파일을 여는 화면의 조회 권한.
// 어드민에서 등록한 디지털 상품 파일을 검수하려면 필요하다. 고객 업로드물
// (사업자등록증 등)은 여기 넣지 말 것 — 읽기 권한이 곧 개인정보 열람이다.
//
// 아카이브 첨부는 사내 문서에 딸린 파일이라 «올린 사람만 읽는» 것이 오히려 틀렸다 —
// 문서 자체가 팀 스페이스에서 관리자 전체에게 열려 있는데 첨부만 못 열면 문서가 반쪽이 된다.
// 이관은 계정 하나가 전부 올리므로, 이 줄이 없으면 나머지 관리자에게 403 이 된다.
//
// 소유자가 아닌 사람에게 여는 예외(이 표·파일 관리자·서비스 위임)는 전부 파일 테넌트 = 요청 테넌트일 때만 연다 —
// 권한 키는 테넌트마다 받으므로, 테넌트 2 의 `catalog.product.read` 가 테넌트 1 파일을 열면 안 된다.
const STAFF_CONTEXT_PERMISSIONS: ReadonlyMap<string, Permission> = new Map<string, Permission>([
  [DIGITAL_ASSET_FILE_CONTEXT_ID, 'catalog.product.read'],
  [ARCHIVE_PAGE_ATTACHMENT_CONTEXT_ID, 'archive.page.read'],
  // 중국 직원이 올리고 한국 쪽이 연다 — 올린 사람만 읽으면 선적 상세에서 원본이 안 열린다.
  [INBOUND_SHIPMENT_LIST_CONTEXT_ID, 'inventory.stock.read'],
]);

/**
 * 고객이 쇼핑몰에서 올리는 컨텍스트. 여기 없는 컨텍스트는 관리자 화면·사내 도구가 쓰는 것이라 직원만 올린다.
 * 쇼핑몰에 새 업로드를 붙이면 여기에 그 컨텍스트를 더한다 — 빠지면 고객 업로드가 403 이다.
 */
export const CUSTOMER_UPLOAD_CONTEXT_IDS: ReadonlySet<string> = new Set([
  'review-media',
  'cs-inquiry',
  'business-verification-file',
  'shop-listing-image',
  ALMOND_TEMPLATE_IMAGE_CONTEXT_ID,
  ALMOND_TEMPLATE_FONT_CONTEXT_ID,
  ALMOND_PRINT_FILE_CONTEXT_ID,
  CUSTOMER_PRINT_FILE_CONTEXT_ID,
  INTERIOR_QUOTE_FILE_CONTEXT_ID,
]);

// 직원 = 권한을 하나라도 가진 계정. 고객 역할은 권한을 받지 않는다(user-service 가 역할별 권한 사본에서 고객 역할을 뺀다).
// 컨텍스트마다 화면 권한을 따로 묻지 않는다 — 한 컨텍스트를 여러 화면이 같이 쓴다.
const ANY_STAFF_PERMISSION: readonly Permission[] = PERMISSION_CATALOG.map((permission) => permission.key);

/** 서비스 위임 토큰의 주체. 사람 주체가 아니다. */
const FILE_DELEGATION: Readonly<Record<FileDelegate, AuthzSubject>> = {
  core: systemPrincipal('core.file-delegation'),
  'ugc-service': systemPrincipal('ugc-service.file-delegation'),
};

@Injectable()
export class FileAccess {
  constructor(
    private readonly repo: FileRepository,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  async loadReadable(fileId: string, user: JwtPayload, tenant: RequestTenantId): Promise<Upload> {
    const file = await this.repo.findById(fileId);
    if (!file || file.status !== 'active') {
      throw new NotFoundError('File not found');
    }
    if (file.isPublic) {
      return file;
    }
    if (this.isOwnerOrFileManager(file, user, tenant)) {
      return file;
    }
    const contextPermission = STAFF_CONTEXT_PERMISSIONS.get(file.contextId);
    if (
      contextPermission &&
      fileBelongsTo(file, tenant) &&
      this.checkpoints.check('file.staff_context_read', this.subjectOf(user), [contextPermission])
    ) {
      return file;
    }
    throw new ForbiddenError('You do not have permission to access this file');
  }

  /** 이 사람이 이 컨텍스트에 올릴 수 있는지. 고객용 컨텍스트는 로그인한 누구나, 그 밖은 직원과 서비스 위임만. */
  assertUploadable(contextId: string, user: JwtPayload): void {
    if (CUSTOMER_UPLOAD_CONTEXT_IDS.has(contextId)) return;
    if (this.checkpoints.check('file.staff_context_upload', this.subjectOf(user), ANY_STAFF_PERMISSION)) return;

    throw new ForbiddenError('You do not have permission to upload to this context');
  }

  async loadPublicServable(fileId: string): Promise<Upload> {
    const file = await this.repo.findById(fileId);
    if (!file || !file.isPublic || file.status !== 'active') {
      throw new NotFoundError('File not found');
    }
    return file;
  }

  async delete(fileId: string, user: JwtPayload, tenant: RequestTenantId): Promise<DeleteResult> {
    const file = await this.repo.findById(fileId);
    if (!file || file.status === 'deleted') {
      throw new NotFoundError('File not found');
    }
    if (!this.isOwnerOrFileManager(file, user, tenant)) {
      throw new ForbiddenError('You do not have permission to delete this file');
    }
    if (file.contextId === 'attendance-request-image') {
      throw new ForbiddenError('출결 참고 이미지는 보관 정책에 따라 관리됩니다.');
    }
    await this.repo.softDelete(fileId);
    return { success: true, message: 'File deleted successfully' };
  }

  /** 판정 지점에 넘길 주체. 허용된 서비스의 위임 토큰은 시스템 주체다. */
  private subjectOf(user: JwtPayload): AuthzSubject {
    const delegation = delegationOf(user);
    return delegation ? FILE_DELEGATION[delegation] : { roles: user.roles ?? [] };
  }

  private isOwnerOrFileManager(file: Upload, user: JwtPayload, tenant: RequestTenantId): boolean {
    if (file.uploadedBy === user.userId) return true;
    if (!fileBelongsTo(file, tenant)) return false;
    return this.checkpoints.check('file.owner_exception', this.subjectOf(user), ['system.file.manage']);
  }
}
