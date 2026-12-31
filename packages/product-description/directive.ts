export const PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID = 'product-description-image';
export const PRODUCT_IMAGE_DIRECTIVE_NAME = 'product-image';

export type ProductImageDirectiveNode = {
  type?: string;
  name?: string;
  attributes?: Record<string, unknown> | null;
  url?: string;
  alt?: string | null;
};

export type ProductImageReference = {
  fileId: string;
  alt: string;
};

export type ProductImageDirectiveParseResult =
  | ({ ok: true } & ProductImageReference)
  | {
      ok: false;
      reason: 'not_product_image_directive' | 'missing_file_id' | 'invalid_file_id';
    };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseProductImageDirective(node: ProductImageDirectiveNode): ProductImageDirectiveParseResult {
  if (node.name !== PRODUCT_IMAGE_DIRECTIVE_NAME) {
    return { ok: false, reason: 'not_product_image_directive' };
  }

  const fileId = node.attributes?.fileId;
  if (typeof fileId !== 'string' || fileId.trim().length === 0) {
    return { ok: false, reason: 'missing_file_id' };
  }

  if (!UUID_RE.test(fileId)) {
    return { ok: false, reason: 'invalid_file_id' };
  }

  const alt = node.attributes?.alt;
  return {
    ok: true,
    fileId,
    alt: typeof alt === 'string' ? alt : '',
  };
}

/** 저장된 글에는 지금 주소 말고 예전 주소로 적힌 사진도 있다. */
const FILE_HOSTS = [
  'file.almondyoung.com',
  'file.almondyoung-next.com',
  'file.dev.almondyoung-next.com',
  'api.almondyoung.com',
  'localhost:3010',
  'almondyoung-demo.s3.ap-northeast-2.amazonaws.com',
];

function toUrl(address: string): URL | null {
  try {
    return /^(?:https?:)?\/\//i.test(address) ? new URL(address, 'https://file.invalid') : null;
  } catch {
    return null;
  }
}

function hostOf(address = ''): string | undefined {
  return toUrl(/^https?:/i.test(address) ? address : `//${address}`)?.host;
}

function readFileAddress(address: string): string | null {
  const url = toUrl(address);
  // S3 주소는 파일 번호 뒤에 확장자가 붙는다
  const fileId = (url?.pathname.split('/').pop() ?? '').replace(/\.\w+$/, '');
  const domain = hostOf(process.env.NEXT_PUBLIC_BACKEND_DOMAIN);
  const hosts = [
    ...FILE_HOSTS,
    hostOf(process.env.NEXT_PUBLIC_FILE_PUBLIC_URL),
    hostOf(process.env.NEXT_PUBLIC_FS_BASE_URL),
    ...(domain ? [`file.${domain}`] : []),
  ];

  return url && hosts.includes(url.host) && UUID_RE.test(fileId) ? fileId.toLowerCase() : null;
}

export function readProductImage(node: ProductImageDirectiveNode): ProductImageReference | null {
  if (node.type === 'image') {
    const fileId = readFileAddress(node.url ?? '');

    return fileId ? { fileId, alt: node.alt ?? '' } : null;
  }

  const parsed = parseProductImageDirective(node);

  return parsed.ok ? { fileId: parsed.fileId, alt: parsed.alt } : null;
}

export function isImageOfFile(node: ProductImageDirectiveNode, fileIdOrAddress: string): boolean {
  const fileId = readProductImage(node)?.fileId.toLowerCase();

  return fileId !== undefined && fileId === (readFileAddress(fileIdOrAddress) ?? fileIdOrAddress.toLowerCase());
}

function escapeDirectiveAttr(value: string): string {
  return value.replace(/[&"<>]/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '"':
        return '&quot;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      default:
        return char;
    }
  });
}

export function createProductImageDirective({ fileId, alt }: ProductImageReference): string {
  const escapedAlt = escapeDirectiveAttr(alt);
  return `::${PRODUCT_IMAGE_DIRECTIVE_NAME}{fileId="${fileId}" alt="${escapedAlt}"}`;
}
