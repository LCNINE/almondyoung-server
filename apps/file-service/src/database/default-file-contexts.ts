export interface FileContextSeed {
  id: string;
  name: string;
  description: string | null;
  allowPublic: boolean;
  allowPrivate: boolean;
  allowedMimeTypes: string[];
  maxFileSize: number;
  pathPrefix: string;
  isActive: boolean;
}

export type FileContextSeedRow = {
  id: string;
  allow_public: boolean;
  allow_private: boolean;
  allowed_mime_types: unknown;
  max_file_size: number | string | bigint;
  path_prefix: string;
  is_active: boolean;
};

export const SKU_3D_MODEL_CONTEXT_ID = 'sku-3d-model';
export const SKU_3D_MODEL_MAX_SIZE_BYTES = 20 * 1024 * 1024;

export const INTERIOR_TOUR_PHOTO_CONTEXT_ID = 'interior-tour-photo';
export const INTERIOR_TOUR_PHOTO_MAX_SIZE_BYTES = 10 * 1024 * 1024;

export const INTERIOR_TOUR_MODEL_CONTEXT_ID = 'interior-tour-model';
export const INTERIOR_TOUR_MODEL_MAX_SIZE_BYTES = 100 * 1024 * 1024;

export const INTERIOR_TOUR_SITE_CONTEXT_ID = 'interior-tour-site';
export const INTERIOR_TOUR_SITE_MAX_SIZE_BYTES = 100 * 1024 * 1024;

/** 3D 작업실 검토 파일(GLB·렌더·Python·blend). 비공개 — 열람은 작업실 권한을 본 core 만 위임 토큰으로 연다. */
export const SKU_3D_WORKSHOP_CONTEXT_ID = 'sku-3d-workshop';
export const SKU_3D_WORKSHOP_MAX_SIZE_BYTES = 50 * 1024 * 1024;

/** 중국 선적 입고리스트 원본(xlsx). 비공개 — 열람은 STAFF_CONTEXT_PERMISSIONS 로 연다. */
export const INBOUND_SHIPMENT_LIST_CONTEXT_ID = 'inbound-shipment-list';

/** 개인정보 유출 피해제보 캡처. 고객 토큰으로는 올리지 못하고 ugc-service 가 대신 올린다(비공개만). */
export const PRIVACY_INCIDENT_REPORT_CONTEXT_ID = 'privacy-incident-report';
export const INBOUND_SHIPMENT_LIST_MAX_SIZE_BYTES = 50 * 1024 * 1024;

export const DIGITAL_ASSET_FILE_CONTEXT_ID = 'digital-asset-file';
export const DIGITAL_ASSET_FILE_MAX_SIZE_BYTES = 10 * 1024 * 1024 * 1024;

/** 아카이브 문서에 딸린 비이미지 첨부. 비공개라 열람은 signed URL 로만 나간다. */
export const ARCHIVE_PAGE_ATTACHMENT_CONTEXT_ID = 'archive-page-attachment';

export const LOGO_CONTEST_IMAGE_CONTEXT_ID = 'logo-contest-image';

export const ALMOND_TEMPLATE_IMAGE_CONTEXT_ID = 'almond-template-image';

/** 시안 디자이너가 올린 글꼴. 고객 편집기가 내려받아 쓰므로 공개다. */
export const ALMOND_TEMPLATE_FONT_CONTEXT_ID = 'almond-template-font';

/** 아몬드템플릿 고객 시안의 인쇄 파일. 어드민 Lambda 응답 상한(6MB)을 피해 S3 서명 URL 로 내려준다. */
export const ALMOND_PRINT_FILE_CONTEXT_ID = 'almond-print-file';

/** 고객이 직접 만들어 올린 인쇄 파일. core 가 주인을 확인한 뒤 서명 URL 로 와우프레스에 넘긴다. */
export const CUSTOMER_PRINT_FILE_CONTEXT_ID = 'customer-print-file';

/** 인테리어 견적 신청 자료(현장 사진·영상·도면·계약서). 비공개 — core 가 메일 링크의 열쇠를 확인한 뒤 서명 URL 로 연다. */
export const INTERIOR_QUOTE_FILE_CONTEXT_ID = 'interior-quote-file';
export const INTERIOR_QUOTE_FILE_MAX_SIZE_BYTES = 200 * 1024 * 1024;

function normalizeAllowedMimeTypes(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value;
  }

  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function fileContextMatchesSeed(row: FileContextSeedRow | undefined, seed: FileContextSeed): boolean {
  if (!row) {
    return false;
  }

  return (
    row.allow_public === seed.allowPublic &&
    row.allow_private === seed.allowPrivate &&
    arraysEqual(normalizeAllowedMimeTypes(row.allowed_mime_types), seed.allowedMimeTypes) &&
    Number(row.max_file_size) === seed.maxFileSize &&
    row.path_prefix === seed.pathPrefix &&
    row.is_active === seed.isActive
  );
}

export const FILE_CONTEXTS: FileContextSeed[] = [
  {
    id: SKU_3D_MODEL_CONTEXT_ID,
    name: 'SKU 3D Model',
    description: 'SKU 실물 3D 모델(GLB), 검수 후 상품 상세에서 사용',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['model/gltf-binary'],
    maxFileSize: SKU_3D_MODEL_MAX_SIZE_BYTES,
    pathPrefix: 'inventory/sku-3d-models',
    isActive: true,
  },
  {
    id: INTERIOR_TOUR_PHOTO_CONTEXT_ID,
    name: 'Interior Tour Photo',
    description: '인테리어 둘러보기 매장 사진',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: INTERIOR_TOUR_PHOTO_MAX_SIZE_BYTES,
    pathPrefix: 'interior/photos',
    isActive: true,
  },
  {
    id: INTERIOR_TOUR_MODEL_CONTEXT_ID,
    name: 'Interior Tour Model',
    description: '인테리어 둘러보기 3D 모델(GLB)',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['model/gltf-binary'],
    maxFileSize: INTERIOR_TOUR_MODEL_MAX_SIZE_BYTES,
    pathPrefix: 'interior/models',
    isActive: true,
  },
  {
    id: INTERIOR_TOUR_SITE_CONTEXT_ID,
    name: 'Interior Tour Site',
    description: '인테리어 둘러보기 3D 투어 사이트(zip)',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['application/zip', 'application/x-zip-compressed'],
    maxFileSize: INTERIOR_TOUR_SITE_MAX_SIZE_BYTES,
    pathPrefix: 'interior/site-archives',
    isActive: true,
  },
  {
    id: SKU_3D_WORKSHOP_CONTEXT_ID,
    name: 'SKU 3D Workshop',
    description: '3D 작업실 승인 전 검토 파일',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: [
      'model/gltf-binary',
      'image/png',
      'image/jpeg',
      'image/webp',
      'text/plain',
      'text/markdown',
      'application/json',
      'application/x-blender',
      // Blender 4.2 이상은 .blend 를 zstd 로 압축해 저장한다
      'application/zstd',
      'application/octet-stream',
    ],
    maxFileSize: SKU_3D_WORKSHOP_MAX_SIZE_BYTES,
    pathPrefix: 'inventory/sku-3d-workshop',
    isActive: true,
  },
  {
    id: 'attendance-request-image',
    name: 'Attendance request evidence',
    description: '출결 정정·예외 참고 이미지',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSize: 10485760,
    pathPrefix: 'attendance/evidence',
    isActive: true,
  },
  {
    id: 'banner-image',
    name: 'Banner Image',
    description: '배너 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10485760,
    pathPrefix: 'banners/images',
    isActive: true,
  },
  {
    id: 'business-verification-file',
    name: 'Business Verification',
    description: '사업자등록증',
    allowPublic: false,
    allowPrivate: true,
    // 사용자가 들고 오는 이미지 포맷은 다 받는다 — 브라우저 저장본은 webp/avif, 아이폰은 heic.
    // svg 는 제외(스크립트 실행 가능). heic 는 관리자 심사 화면에서 미리보기 대신 다운로드 링크로 떨어진다.
    allowedMimeTypes: [
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/avif',
      'image/heic',
      'image/heif',
    ],
    maxFileSize: 20971520,
    pathPrefix: 'business/verification',
    isActive: true,
  },
  {
    id: DIGITAL_ASSET_FILE_CONTEXT_ID,
    name: 'Digital Asset File',
    description: '라이브러리 디지털 자산 파일',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: [],
    maxFileSize: DIGITAL_ASSET_FILE_MAX_SIZE_BYTES,
    pathPrefix: 'library/digital-assets',
    isActive: true,
  },
  {
    id: 'category-image',
    name: 'Category Image',
    description: '카테고리 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10485760,
    pathPrefix: 'categories/images',
    isActive: true,
  },
  {
    id: 'cs-inquiry',
    name: 'cs inquiry',
    description: 'cs문의 이미지',
    allowPublic: true,
    allowPrivate: true,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10485760,
    pathPrefix: 'cs/inquiry',
    isActive: true,
  },
  {
    id: PRIVACY_INCIDENT_REPORT_CONTEXT_ID,
    name: 'privacy incident report',
    description: '개인정보 유출 피해제보 캡처',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10485760,
    pathPrefix: 'cs/privacy-incident-reports',
    isActive: true,
  },
  {
    id: 'invoice',
    name: 'Invoice',
    description: '세금계산서',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['application/pdf'],
    maxFileSize: 10485760,
    pathPrefix: 'finance/invoices',
    isActive: true,
  },
  {
    id: 'archive-page-image',
    name: 'Archive Page Image',
    description: '사내 아카이브 문서 본문 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 20971520,
    pathPrefix: 'archive/page-image',
    isActive: true,
  },
  {
    id: ARCHIVE_PAGE_ATTACHMENT_CONTEXT_ID,
    name: 'Archive Page Attachment',
    description: '아카이브 문서에 딸린 비이미지 첨부(문서·표·영상 등)',
    // 내부 문서라 «URL 만 알면 누구나»가 실수로도 생기면 안 된다.
    // 공개를 아예 막고, 열람은 관리자 인증을 거친 signed URL 로만.
    allowPublic: false,
    allowPrivate: true,
    // 노션 export 에 pdf·hwp·xlsx·ai·docx·pptx·m4a·mp4·csv 가 섞여 있고,
    // hwp·ai 처럼 브라우저가 MIME 을 못 붙이는 것도 있다. 종류로 거르는 대신
    // 크기와 공개 여부로 막는다.
    // 실물 자료의 최대 첨부가 560MB(교육 영상)다. 상한을 그 아래로 두면 조용히 빠진다.
    allowedMimeTypes: ['*/*'],
    maxFileSize: 629145600,
    pathPrefix: 'archive/page-attachment',
    isActive: true,
  },
  {
    id: 'notice-content-image',
    name: 'Notice Content Image',
    description: '공지사항 본문 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10485760,
    pathPrefix: 'notices/content-image',
    isActive: true,
  },
  {
    id: 'shop-listing-image',
    name: 'Shop Listing Image',
    description: '샵 매매 글 사진 (관리자·회원 업로드). 첫 장이 썸네일',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10485760,
    pathPrefix: 'shop-listings/images',
    isActive: true,
  },
  {
    id: 'product-bulk-form',
    name: 'Product Bulk Form',
    description: '상품 일괄 등록/수정 양식 워크북(xlsx)',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    maxFileSize: 52428800,
    pathPrefix: 'products/bulk-forms',
    isActive: true,
  },
  {
    id: INBOUND_SHIPMENT_LIST_CONTEXT_ID,
    name: 'Inbound Shipment List',
    description: '선적 입고리스트 원본(xlsx)',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    maxFileSize: INBOUND_SHIPMENT_LIST_MAX_SIZE_BYTES,
    pathPrefix: 'inventory/inbound-shipment-lists',
    isActive: true,
  },
  {
    id: 'product-description-image',
    name: 'Product Description Image',
    description: '상품 상세설명 본문 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 20971520,
    pathPrefix: 'products/description-image',
    isActive: true,
  },
  {
    id: 'product-image',
    name: 'Product Image',
    description: '상품 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSize: 10485760,
    pathPrefix: 'products/images',
    isActive: true,
  },
  {
    id: 'product-variant-image',
    name: 'Product Variant Image',
    description: '상품 품목 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10485760,
    pathPrefix: 'products/variants/images',
    isActive: true,
  },
  {
    id: 'receipt',
    name: 'Receipt',
    description: '영수증',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png'],
    maxFileSize: 5242880,
    pathPrefix: 'finance/receipts',
    isActive: true,
  },
  {
    id: 'review-media',
    name: 'Review Media',
    description: '리뷰 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*', 'video/*'],
    maxFileSize: 104857600,
    pathPrefix: 'reviews/media',
    isActive: true,
  },
  {
    // 로고 공모전 출품 이미지. mime 을 `image/*` 로 두면 svg 가 통과해 스크립트가 섞인
    // 이미지를 게시판에 띄우게 된다 — 래스터 세 종류만 명시한다.
    id: LOGO_CONTEST_IMAGE_CONTEXT_ID,
    name: 'Logo Contest Image',
    description: '로고 공모전 출품 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSize: 10485760,
    pathPrefix: 'contests/logo-image',
    isActive: false,
  },
  {
    id: ALMOND_PRINT_FILE_CONTEXT_ID,
    name: 'Almond Print File',
    description: '아몬드템플릿 고객 시안의 인쇄 파일(PDF·EPS·JPG)',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['application/pdf', 'application/postscript', 'application/eps', 'image/jpeg'],
    maxFileSize: 314572800,
    pathPrefix: 'almond-template/print',
    isActive: true,
  },
  {
    id: CUSTOMER_PRINT_FILE_CONTEXT_ID,
    name: 'Customer Print File',
    description: '내 파일로 주문에서 고객이 올린 인쇄 파일(AI·EPS·PDF·JPG·PNG)',
    allowPublic: false,
    allowPrivate: true,
    // .ai·.eps 는 브라우저가 MIME 을 못 붙이거나 제각각 붙인다. 형식은 core 가 상품별 확장자로 거른다
    allowedMimeTypes: ['*/*'],
    maxFileSize: 314572800,
    pathPrefix: 'print-order/customer',
    isActive: true,
  },
  {
    id: INTERIOR_QUOTE_FILE_CONTEXT_ID,
    name: 'Interior Quote File',
    description: '인테리어 견적 신청 자료(사진·영상·도면·임대차계약서)',
    allowPublic: false,
    allowPrivate: true,
    // svg 는 스크립트를 담을 수 있어 `image/*` 로 열지 않는다
    allowedMimeTypes: [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/heic',
      'image/heif',
      'video/mp4',
      'video/quicktime',
      'video/webm',
      'application/pdf',
    ],
    maxFileSize: INTERIOR_QUOTE_FILE_MAX_SIZE_BYTES,
    pathPrefix: 'interior/quotes',
    isActive: true,
  },
  {
    id: ALMOND_TEMPLATE_IMAGE_CONTEXT_ID,
    name: 'Almond Template Image',
    description: '아몬드템플릿 시안에 들어간 이미지',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSize: 10485760,
    pathPrefix: 'almond-template/image',
    isActive: true,
  },
  {
    id: ALMOND_TEMPLATE_FONT_CONTEXT_ID,
    name: 'Almond Template Font',
    description: '아몬드템플릿 시안 디자이너가 올린 글꼴(TTF·OTF·WOFF·WOFF2)',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['font/ttf', 'font/otf', 'font/woff', 'font/woff2'],
    maxFileSize: 52428800,
    pathPrefix: 'almond-template/font',
    isActive: true,
  },
  {
    id: 'shipment-label',
    name: 'Shipment Label',
    description: '택배 송장 (운송장)',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['application/pdf', 'image/png'],
    maxFileSize: 5242880,
    pathPrefix: 'shipments/labels',
    isActive: true,
  },
  {
    id: 'user-avatar',
    name: 'User Avatar',
    description: '사용자 프로필 사진',
    allowPublic: true,
    allowPrivate: true,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 5242880,
    pathPrefix: 'users/avatars',
    isActive: true,
  },
  {
    id: 'user-document',
    name: 'User Document',
    description: '신분증, 개인 서류',
    allowPublic: false,
    allowPrivate: true,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'application/pdf', 'text/plain', 'text/csv', 'application/json'],
    maxFileSize: 20971520,
    pathPrefix: 'users/documents',
    isActive: true,
  },
  {
    id: 'sku-reference-photo',
    name: 'SKU Reference Photo',
    description: 'SKU 실물 사진(실측 작업)',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSize: 26214400,
    pathPrefix: 'inventory/sku-reference-photos',
    isActive: true,
  },
];
