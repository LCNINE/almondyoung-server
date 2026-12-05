import { ConfigService } from '@nestjs/config';
import { CopyObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { PUBLIC_FILE_CACHE_CONTROL, S3StorageProvider } from './s3-storage.provider';

// getSignedUrl 은 네트워크 없이 서명만 계산하므로 더미 자격증명으로 실 서명을 검증한다.
describe('S3StorageProvider', () => {
  let provider: S3StorageProvider;

  beforeEach(() => {
    const env: Record<string, string> = {
      STORAGE_PROVIDER: 'S3',
      AWS_REGION: 'ap-northeast-2',
      AWS_ACCESS_KEY_ID: 'test-access-key',
      AWS_SECRET_ACCESS_KEY: 'test-secret-key',
    };
    const configService = {
      get: jest.fn((key: string, def?: string) => env[key] ?? def),
      getOrThrow: jest.fn((key: string) => {
        if (!env[key]) throw new Error(`missing ${key}`);
        return env[key];
      }),
    } as unknown as ConfigService;

    provider = new S3StorageProvider(configService);
    provider.onModuleInit();
  });

  function signedHeadersOf(url: string): string {
    const value = new URL(url).searchParams.get('X-Amz-SignedHeaders');
    return decodeURIComponent(value ?? '');
  }

  describe('createDirectUpload', () => {
    it('공개 업로드는 x-amz-acl 이 서명된 쿼리로 들어가고 Content-Type 헤더를 돌려준다', async () => {
      const result = await provider.createDirectUpload({
        bucket: 'public-bucket',
        key: 'banners/images/2026/08/f1.webp',
        contentType: 'image/webp',
        contentLength: 1234,
        isPublic: true,
        expiresIn: 600,
      });

      const params = new URL(result.uploadUrl).searchParams;
      expect(params.get('x-amz-acl')).toBe('public-read');
      expect(params.get('X-Amz-Signature')).toBeTruthy();
      expect(result.headers).toEqual({ 'Content-Type': 'image/webp' });
      expect(result.uploadUrl).toContain('public-bucket');
      expect(result.fileUrl).toBe(
        'https://public-bucket.s3.ap-northeast-2.amazonaws.com/banners/images/2026/08/f1.webp',
      );
    });

    it('비공개 업로드는 비공개 버킷으로 가고 ACL 을 붙이지 않는다', async () => {
      const result = await provider.createDirectUpload({
        bucket: 'private-bucket',
        key: 'library/digital-assets/2026/08/f2.zip',
        contentType: 'application/zip',
        contentLength: 1234,
        isPublic: false,
        expiresIn: 600,
      });

      const params = new URL(result.uploadUrl).searchParams;
      expect(params.get('x-amz-acl')).toBeNull();
      expect(result.headers).toEqual({ 'Content-Type': 'application/zip' });
      expect(result.uploadUrl).toContain('private-bucket');
    });

    it('형식과 크기를 서명에 넣는다 — 발급 때 검증한 것과 다른 본문은 스토리지가 받지 않는다', async () => {
      const sign = (contentType: string, contentLength: number) =>
        provider.createDirectUpload({
          bucket: 'public-bucket',
          key: 'a/b.webp',
          contentType,
          contentLength,
          isPublic: true,
          expiresIn: 600,
        });

      const base = await sign('image/webp', 1000);
      expect(signedHeadersOf(base.uploadUrl)).toBe('content-length;content-type;host');

      // 서명은 헤더 값에 묶인다 — 형식이나 크기가 다르면 서명이 달라진다(= 같은 URL 로 다른 값을 PUT 하면 불일치).
      const signatureOf = (url: string) => new URL(url).searchParams.get('X-Amz-Signature');
      jest.useFakeTimers({ now: new Date('2026-12-05T00:00:00Z') });
      try {
        const [a, b, c, d] = await Promise.all([
          sign('image/webp', 1000),
          sign('image/webp', 1000),
          sign('image/svg+xml', 1000),
          sign('image/webp', 1001),
        ]);
        expect(signatureOf(a.uploadUrl)).toBe(signatureOf(b.uploadUrl));
        expect(signatureOf(c.uploadUrl)).not.toBe(signatureOf(a.uploadUrl));
        expect(signatureOf(d.uploadUrl)).not.toBe(signatureOf(a.uploadUrl));
      } finally {
        jest.useRealTimers();
      }
    });

    it('checksum 파라미터를 서명에 넣지 않는다 — 있으면 브라우저의 실제 본문 PUT 이 전부 거부된다', async () => {
      const result = await provider.createDirectUpload({
        bucket: 'public-bucket',
        key: 'a/b.webp',
        contentType: 'image/webp',
        contentLength: 1234,
        isPublic: true,
        expiresIn: 600,
      });

      const params = new URL(result.uploadUrl).searchParams;
      expect([...params.keys()].filter((k) => k.toLowerCase().includes('checksum'))).toEqual([]);
    });
  });

  describe('공개 파일 장기 캐시', () => {
    it('PUBLIC_FILE_CACHE_CONTROL 은 1년 immutable 이다', () => {
      expect(PUBLIC_FILE_CACHE_CONTROL).toBe('public, max-age=31536000, immutable');
    });

    it('직접 업로드 서명은 CacheControl 을 넣지 않는다 — 브라우저가 싣지 않는 헤더를 서명하면 PUT 이 거부된다', async () => {
      const result = await provider.createDirectUpload({
        bucket: 'public-bucket',
        key: 'interior/photos/2026/12/p1.webp',
        contentType: 'image/webp',
        contentLength: 1234,
        isPublic: true,
        expiresIn: 600,
      });

      expect(result.headers).toEqual({ 'Content-Type': 'image/webp' });
      expect(signedHeadersOf(result.uploadUrl)).toBe('content-length;content-type;host');
      expect(new URL(result.uploadUrl).searchParams.get('Cache-Control')).toBeNull();
    });

    it('setPublicCacheControl 은 제자리 CopyObject 로 헤더만 바꾸고 타입·ACL·메타데이터를 보존한다', async () => {
      const send = jest.fn().mockResolvedValue({});
      (provider as unknown as { s3Client: { send: jest.Mock } }).s3Client = { send };

      await provider.setPublicCacheControl({
        bucket: 'public-bucket',
        key: 'interior/models/2026/12/m1.glb',
        contentType: 'model/gltf-binary',
        metadata: { owner: 'u1' },
      });

      const command = send.mock.calls[0][0] as CopyObjectCommand;
      expect(command).toBeInstanceOf(CopyObjectCommand);
      expect(command.input).toMatchObject({
        Bucket: 'public-bucket',
        Key: 'interior/models/2026/12/m1.glb',
        CopySource: 'public-bucket/interior/models/2026/12/m1.glb',
        MetadataDirective: 'REPLACE',
        CacheControl: PUBLIC_FILE_CACHE_CONTROL,
        ACL: 'public-read',
        ContentType: 'model/gltf-binary',
        Metadata: { owner: 'u1' },
      });
    });

    it.each([
      [true, PUBLIC_FILE_CACHE_CONTROL],
      [false, undefined],
    ])('프록시 업로드 isPublic=%s 는 CacheControl=%s 로 올린다', async (isPublic, expected) => {
      const send = jest.fn().mockResolvedValue({ ETag: 'etag' });
      (provider as unknown as { s3Client: { send: jest.Mock } }).s3Client = { send };

      await provider.upload({
        bucket: 'any-bucket',
        key: 'interior/photos/2026/12/p3.webp',
        buffer: Buffer.from('x'),
        contentType: 'image/webp',
        isPublic,
      });

      const command = send.mock.calls[0][0] as PutObjectCommand;
      expect(command.input.CacheControl).toBe(expected);
    });
  });

  describe('버킷', () => {
    it('버킷은 env 가 아니라 요청이 정한다 — 테넌트 버킷 이름이 URL 에 그대로 나온다', async () => {
      const result = await provider.createDirectUpload({
        bucket: 'tenant-two-public',
        key: 'products/images/2026/11/f3.png',
        contentType: 'image/png',
        contentLength: 1234,
        isPublic: true,
        expiresIn: 600,
      });

      expect(result.fileUrl).toBe(
        'https://tenant-two-public.s3.ap-northeast-2.amazonaws.com/products/images/2026/11/f3.png',
      );
      expect(new URL(result.uploadUrl).hostname).toBe('tenant-two-public.s3.ap-northeast-2.amazonaws.com');
    });

    it('버킷이 없는 요청은 어느 버킷에도 쓰지 않고 실패한다', async () => {
      await expect(
        provider.createDirectUpload({
          bucket: undefined,
          key: 'a/b.png',
          contentType: 'image/png',
          contentLength: 1234,
          isPublic: true,
          expiresIn: 600,
        }),
      ).rejects.toThrow();
    });
  });

  describe('getSignedUrl (download 회귀)', () => {
    it('GET presign 은 종전대로 서명되고 Content-Type 을 서명에 넣지 않는다', async () => {
      const result = await provider.getSignedUrl({
        bucket: 'private-bucket',
        key: 'library/digital-assets/2026/08/f2.zip',
        expiresIn: 300,
        operation: 'get',
        isPublic: false,
        responseContentDisposition: "attachment; filename*=UTF-8''f2.zip",
      });

      const url = new URL(result.signedUrl);
      expect(url.hostname).toContain('private-bucket');
      expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
      expect(url.searchParams.get('response-content-disposition')).toContain('attachment');
      expect(signedHeadersOf(result.signedUrl)).toBe('host');
    });
  });
});
