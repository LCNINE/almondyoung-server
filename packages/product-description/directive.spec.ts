import {
  createProductImageDirective,
  isImageOfFile,
  parseProductImageDirective,
  PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID,
  PRODUCT_IMAGE_DIRECTIVE_NAME,
  readProductImage,
} from './directive';

describe('product description image directive', () => {
  const fileId = '018f70fb-8a0f-7d44-9f1b-4d6f563a1111';

  it('defines the file-service context and directive name', () => {
    expect(PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID).toBe('product-description-image');
    expect(PRODUCT_IMAGE_DIRECTIVE_NAME).toBe('product-image');
  });

  it('parses a valid product-image directive node', () => {
    const result = parseProductImageDirective({
      type: 'leafDirective',
      name: 'product-image',
      attributes: { fileId, alt: '상세 이미지' },
    });

    expect(result).toEqual({
      ok: true,
      fileId,
      alt: '상세 이미지',
    });
  });

  it('rejects nodes with a different directive name', () => {
    const result = parseProductImageDirective({
      type: 'leafDirective',
      name: 'image',
      attributes: { fileId },
    });

    expect(result).toEqual({
      ok: false,
      reason: 'not_product_image_directive',
    });
  });

  it('rejects a missing or invalid fileId', () => {
    expect(
      parseProductImageDirective({
        type: 'leafDirective',
        name: 'product-image',
        attributes: {},
      }),
    ).toEqual({ ok: false, reason: 'missing_file_id' });

    expect(
      parseProductImageDirective({
        type: 'leafDirective',
        name: 'product-image',
        attributes: { fileId: 'https://example.com/image.png' },
      }),
    ).toEqual({ ok: false, reason: 'invalid_file_id' });
  });

  it('creates a markdown directive string with directive-safe alt text entities', () => {
    expect(createProductImageDirective({ fileId, alt: 'AT&T "nail" <sample> \\ path' })).toBe(
      '::product-image{fileId="018f70fb-8a0f-7d44-9f1b-4d6f563a1111" alt="AT&amp;T &quot;nail&quot; &lt;sample&gt; \\ path"}',
    );
  });

  describe('사진 주소', () => {
    const read = (url: string) => readProductImage({ type: 'image', url, alt: '병' });

    it.each([
      `https://file.almondyoung.com/files/public/${fileId}`,
      `https://file.almondyoung.com/files/${fileId}`,
      `//file.almondyoung.com/files/public/${fileId}?w=800#top`,
      `HTTPS://FILE.almondyoung.com/files/public/${fileId.toUpperCase()}`,
      `https://file.almondyoung.com:443/files/public/${fileId}`,
      `http://file.almondyoung.com:80/files/public/${fileId}`,
      `//file.almondyoung.com:443/files/public/${fileId}`,
      `https://file.almondyoung-next.com/files/public/${fileId}`,
      `https://almondyoung-demo.s3.ap-northeast-2.amazonaws.com/products/description-image/2026/05/${fileId}.jpg`,
      `https://file.dev.almondyoung-next.com/files/${fileId}`,
      `https://api.almondyoung.com/file-service/files/public/${fileId}`,
      `http://localhost:3010/files/public/${fileId}`,
    ])('우리 파일 주소로 읽는다: %s', (url) => {
      expect(read(url)).toEqual({ fileId, alt: '병' });
    });

    it.each([
      `https://image.example/files/public/${fileId}`,
      `https://file.almondyoung.com.example/files/public/${fileId}`,
      `https://image.example/https://file.almondyoung.com/files/public/${fileId}`,
      `https://file.almondyoung.com@image.example/files/public/${fileId}`,
      `ftp://file.almondyoung.com/files/public/${fileId}`,
      `https://file.almondyoung.com:8443/files/public/${fileId}`,
      `http://file.almondyoung.com:443/files/public/${fileId}`,
      `/files/public/${fileId}`,
      'https://file.almondyoung.com/logo.png',
      'https://',
      `https://[/${fileId}`,
    ])('우리 파일 주소가 아니다: %s', (url) => {
      expect(read(url)).toBeNull();
    });

    describe('배포 설정에 있는 주소', () => {
      const before = { ...process.env };

      afterEach(() => {
        process.env = { ...before };
      });

      it.each([
        ['NEXT_PUBLIC_FILE_PUBLIC_URL', 'https://file.tenant-2.example/'],
        ['NEXT_PUBLIC_BACKEND_DOMAIN', 'tenant-2.example'],
        ['NEXT_PUBLIC_BACKEND_DOMAIN', 'https://tenant-2.example/'],
        ['NEXT_PUBLIC_BACKEND_DOMAIN', 'Tenant-2.example:443'],
        ['NEXT_PUBLIC_FS_BASE_URL', 'https://file.tenant-2.example'],
      ])('%s=%s', (name, value) => {
        const url = `https://file.tenant-2.example/files/public/${fileId}`;

        expect(read(url)).toBeNull();

        process.env[name] = value;

        expect(read(url)).toEqual({ fileId, alt: '병' });
      });

      it.each([undefined, '', 'https://'])('백엔드 도메인이 비어 있으면 어떤 주소도 더하지 않는다: %p', (value) => {
        delete process.env.NEXT_PUBLIC_BACKEND_DOMAIN;

        if (value !== undefined) {
          process.env.NEXT_PUBLIC_BACKEND_DOMAIN = value;
        }

        expect(read(`https://file.undefined/files/public/${fileId}`)).toBeNull();
        expect(read(`https://file./files/public/${fileId}`)).toBeNull();
      });
    });

    it('바깥 주소의 사진은 우리 파일과 같은 사진이 아니다', () => {
      const url = `https://image.example/${fileId}`;

      expect(isImageOfFile({ type: 'image', url }, url)).toBe(false);
      expect(isImageOfFile({ type: 'image', url }, fileId)).toBe(false);
    });
  });
});
