import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestError, ForbiddenError, NotFoundError } from '@app/shared';
import { UploadService } from './upload.service';
import { StorageService } from '../storage/storage.service';
import { PathBuilderService } from '../storage/path-builder.service';
import { FileRepository } from '../shared/repositories/file.repository';
import { FileContextRepository } from '../shared/repositories/file-context.repository';
import { FileContextValidator } from '../shared/services/file-context-validator.service';
import { FileTypeDetector } from '../shared/services/file-type-detector.service';
import { StorageProviderType } from '../storage/storage-provider.interface';
import { FileContext, Upload } from '../shared/types/file.types';
import { LOGO_CONTEST_IMAGE_CONTEXT_ID } from '../database/default-file-contexts';
import { createCheckpointsForTesting, PermissionCheckpoints } from '@app/authorization';
import { FileAccess } from '../access/file-access';
import { JwtPayload } from '../shared/types/jwt-payload.interface';

const uploader: JwtPayload = { userId: 'user-1', email: '', roles: ['admin'] };
const customer: JwtPayload = { userId: 'customer-1', email: '', roles: ['user'] };

describe('UploadService (direct upload)', () => {
  let service: UploadService;
  let storageService: {
    supportsDirectUpload: jest.Mock;
    createDirectUpload: jest.Mock;
    headObject: jest.Mock;
    setPublicCacheControl: jest.Mock;
    delete: jest.Mock;
    upload: jest.Mock;
  };
  let directPort: { createDirectUpload: jest.Mock; headObject: jest.Mock };
  let fileRepository: {
    create: jest.Mock;
    findById: jest.Mock;
    updateStatus: jest.Mock;
    softDelete: jest.Mock;
  };
  let fileContextRepository: { findById: jest.Mock };
  let fileTypeDetector: FileTypeDetector;

  const imageContext = {
    id: 'banner-image',
    name: 'Banner Image',
    allowPublic: true,
    allowPrivate: false,
    allowedMimeTypes: ['image/*'],
    maxFileSize: 10 * 1024 * 1024,
    pathPrefix: 'banners/images',
    isActive: true,
  } as unknown as FileContext;

  const pendingFile = {
    id: 'file-1',
    fileName: 'file-1.webp',
    originalName: 'photo.webp',
    mimeType: 'image/webp',
    size: 5_000_000,
    filePath: 'banners/images/2026/08/file-1.webp',
    url: 'https://bucket.example/banners/images/2026/08/file-1.webp',
    storageProvider: 's3',
    status: 'pending',
    contextId: 'banner-image',
    uploadedBy: 'user-1',
    isPublic: true,
    tenantId: '1',
    metadata: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    activatedAt: null,
  } as unknown as Upload;

  beforeEach(async () => {
    directPort = {
      createDirectUpload: jest.fn().mockResolvedValue({
        provider: StorageProviderType.S3,
        uploadUrl: 'https://bucket.example/signed-put',
        headers: { 'Content-Type': 'image/webp' },
        fileUrl: 'https://bucket.example/banners/images/2026/08/file-1.webp',
        expiresAt: new Date(Date.now() + 600_000),
      }),
      headObject: jest.fn(),
    };
    storageService = {
      supportsDirectUpload: jest.fn().mockReturnValue(true),
      createDirectUpload: jest.fn((_tenant: unknown, req: unknown): unknown => directPort.createDirectUpload(req)),
      headObject: jest.fn((_tenant: unknown, req: unknown): unknown => directPort.headObject(req)),
      setPublicCacheControl: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
      upload: jest.fn(),
    };
    fileRepository = {
      create: jest.fn().mockImplementation((data: Record<string, unknown>) => Promise.resolve(data)),
      findById: jest.fn(),
      updateStatus: jest.fn(),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    fileContextRepository = { findById: jest.fn().mockResolvedValue(imageContext) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UploadService,
        FileContextValidator,
        FileTypeDetector,
        PathBuilderService,
        { provide: StorageService, useValue: storageService },
        { provide: FileRepository, useValue: fileRepository },
        { provide: FileContextRepository, useValue: fileContextRepository },
        FileAccess,
        { provide: PermissionCheckpoints, useValue: createCheckpointsForTesting({ admin: ['catalog.product.read'] }) },
      ],
    }).compile();

    service = module.get(UploadService);
    fileTypeDetector = module.get(FileTypeDetector);
  });

  it.each(['upload', 'presign'])('종료된 공모전의 %s 업로드를 DB 상태와 무관하게 차단한다', async (method) => {
    fileContextRepository.findById.mockResolvedValue({ ...imageContext, id: LOGO_CONTEST_IMAGE_CONTEXT_ID });

    const result =
      method === 'upload'
        ? service.uploadFile(
            {
              buffer: Buffer.from('image'),
              size: 5,
              mimetype: 'image/png',
              originalname: 'logo.png',
            } as Express.Multer.File,
            { contextId: LOGO_CONTEST_IMAGE_CONTEXT_ID },
            uploader,
            '1',
          )
        : service.presignUpload(
            { contextId: LOGO_CONTEST_IMAGE_CONTEXT_ID, fileName: 'logo.png', size: 100, mimeType: 'image/png' },
            uploader,
            '1',
          );

    await expect(result).rejects.toThrow('로고 공모전이 종료되어 이미지를 업로드할 수 없습니다.');
    expect(storageService.upload).not.toHaveBeenCalled();
    expect(storageService.createDirectUpload).not.toHaveBeenCalled();
    expect(fileRepository.create).not.toHaveBeenCalled();
  });

  describe('uploadFile — 저장하는 형식', () => {
    // 1x1 PNG
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const fileOf = (buffer: Buffer, mimetype: string, originalname: string) =>
      ({ buffer, size: buffer.length, mimetype, originalname }) as Express.Multer.File;

    beforeEach(() => {
      storageService.upload.mockResolvedValue({
        key: 'banners/images/k.png',
        url: 'https://bucket.example/banners/images/k.png',
        provider: StorageProviderType.S3,
      });
    });

    it('내용으로 판별된 형식으로 저장한다 — 신고한 형식이 달라도', async () => {
      // file-type 은 ESM 전용이라 jest 에서는 불러지지 않는다 — 판별 결과만 세운다.
      jest.spyOn(fileTypeDetector, 'detectMimeType').mockResolvedValue('image/png');

      await service.uploadFile(fileOf(PNG, 'image/svg+xml', 'x.svg'), { contextId: 'banner-image' }, uploader, '1');

      expect(storageService.upload).toHaveBeenCalledWith('1', expect.objectContaining({ contentType: 'image/png' }));
      expect(fileRepository.create).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'image/png' }));
    });

    it('`image/*` 컨텍스트는 svg 를 받지 않는다', async () => {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

      for (const mimetype of ['image/svg+xml', 'image/svg', 'image/svg+xml; charset=utf-8', 'image/SVG+XML']) {
        await expect(
          service.uploadFile(fileOf(svg, mimetype, 'x.svg'), { contextId: 'banner-image' }, uploader, '1'),
        ).rejects.toThrow(BadRequestError);
      }
      expect(storageService.upload).not.toHaveBeenCalled();
    });

    it('svg 를 이름으로 적은 컨텍스트는 받는다', async () => {
      fileContextRepository.findById.mockResolvedValue({ ...imageContext, allowedMimeTypes: ['image/svg+xml'] });
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

      await service.uploadFile(fileOf(svg, 'image/svg+xml', 'x.svg'), { contextId: 'banner-image' }, uploader, '1');

      expect(storageService.upload).toHaveBeenCalledWith(
        '1',
        expect.objectContaining({ contentType: 'image/svg+xml' }),
      );
    });
  });

  describe('presignUpload', () => {
    const dto = {
      contextId: 'banner-image',
      fileName: 'photo.webp',
      size: 5_000_000,
      mimeType: 'image/webp',
    };

    it('발급 시점에 컨텍스트 검증을 통과하면 pending 레코드를 만들고 presigned URL 을 돌려준다', async () => {
      const result = await service.presignUpload(dto, uploader, '1');

      expect(result.uploadUrl).toBe('https://bucket.example/signed-put');
      expect(result.headers['Content-Type']).toBe('image/webp');
      expect(result.fileId).toBeDefined();

      expect(fileRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'pending',
          contextId: 'banner-image',
          uploadedBy: 'user-1',
          originalName: 'photo.webp',
          mimeType: 'image/webp',
          size: 5_000_000,
          isPublic: true,
          storageProvider: 's3',
        }),
      );

      expect(directPort.createDirectUpload).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'image/webp', contentLength: 5_000_000, isPublic: true }),
      );
    });

    it('신고 크기가 컨텍스트 상한을 넘으면 발급을 거부한다', async () => {
      await expect(service.presignUpload({ ...dto, size: 11 * 1024 * 1024 }, uploader, '1')).rejects.toThrow(
        BadRequestError,
      );
      expect(fileRepository.create).not.toHaveBeenCalled();
    });

    it('허용 안 된 MIME 타입이면 발급을 거부한다', async () => {
      await expect(service.presignUpload({ ...dto, mimeType: 'application/zip' }, uploader, '1')).rejects.toThrow(
        BadRequestError,
      );
    });

    it('`image/*` 컨텍스트는 svg 발급을 거부한다', async () => {
      await expect(service.presignUpload({ ...dto, mimeType: 'image/svg+xml' }, uploader, '1')).rejects.toThrow(
        BadRequestError,
      );
      expect(directPort.createDirectUpload).not.toHaveBeenCalled();
    });

    it('비활성 컨텍스트면 발급을 거부한다', async () => {
      fileContextRepository.findById.mockResolvedValue({ ...imageContext, isActive: false });
      await expect(service.presignUpload(dto, uploader, '1')).rejects.toThrow(BadRequestError);
    });

    it('직접 업로드를 지원하지 않는 프로바이더면 404 로 거부해 클라이언트가 폴백하게 한다', async () => {
      storageService.supportsDirectUpload.mockReturnValue(false);
      await expect(service.presignUpload(dto, uploader, '1')).rejects.toThrow(NotFoundError);
    });
  });

  describe('confirmUpload', () => {
    beforeEach(() => {
      fileRepository.findById.mockResolvedValue(pendingFile);
      directPort.headObject.mockResolvedValue({ size: 5_000_000, contentType: 'image/webp' });
      fileRepository.updateStatus.mockImplementation((_id: string, status: string, extra?: Record<string, unknown>) =>
        Promise.resolve({ ...pendingFile, status, ...extra }),
      );
    });

    it('객체가 실재하면 실측 크기로 active 전환하고 업로드 응답 모양을 돌려준다', async () => {
      const result = await service.confirmUpload('file-1', 'user-1');

      expect(fileRepository.updateStatus).toHaveBeenCalledWith(
        'file-1',
        'active',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        expect.objectContaining({ size: 5_000_000, activatedAt: expect.any(Date) }),
      );
      expect(result).toEqual({
        id: 'file-1',
        url: pendingFile.url,
        fileName: 'file-1.webp',
        size: 5_000_000,
        status: 'active',
        isPublic: true,
      });
    });

    it('공개 파일은 확정 뒤 HEAD 의 타입·메타데이터로 캐시 헤더를 붙인다', async () => {
      directPort.headObject.mockResolvedValue({
        size: 5_000_000,
        contentType: 'image/webp',
        metadata: { owner: 'u1' },
      });

      await service.confirmUpload('file-1', 'user-1');

      expect(storageService.setPublicCacheControl).toHaveBeenCalledWith(pendingFile.tenantId, {
        key: pendingFile.filePath,
        contentType: 'image/webp',
        metadata: { owner: 'u1' },
      });
    });

    it('비공개 파일은 캐시 헤더를 붙이지 않는다', async () => {
      fileRepository.findById.mockResolvedValue({ ...pendingFile, isPublic: false });

      await service.confirmUpload('file-1', 'user-1');

      expect(storageService.setPublicCacheControl).not.toHaveBeenCalled();
    });

    it('캐시 헤더 설정이 실패해도 확정은 성공한다', async () => {
      storageService.setPublicCacheControl.mockRejectedValue(new Error('copy denied'));

      const result = await service.confirmUpload('file-1', 'user-1');

      expect(result.status).toBe('active');
    });

    it('스토리지에 객체가 없으면 거부한다', async () => {
      directPort.headObject.mockResolvedValue(null);
      await expect(service.confirmUpload('file-1', 'user-1')).rejects.toThrow(BadRequestError);
      expect(fileRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('실측 크기가 컨텍스트 상한을 넘으면 객체를 지우고 거부한다', async () => {
      directPort.headObject.mockResolvedValue({ size: 11 * 1024 * 1024 });

      await expect(service.confirmUpload('file-1', 'user-1')).rejects.toThrow(BadRequestError);
      expect(storageService.delete).toHaveBeenCalledWith('1', {
        key: pendingFile.filePath,
        isPublic: true,
      });
      expect(fileRepository.softDelete).toHaveBeenCalledWith('file-1');
      expect(fileRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('실제 올라온 Content-Type 이 화이트리스트를 벗어나면 객체를 지우고 거부한다', async () => {
      directPort.headObject.mockResolvedValue({ size: 1000, contentType: 'text/html' });

      await expect(service.confirmUpload('file-1', 'user-1')).rejects.toThrow(BadRequestError);
      expect(storageService.delete).toHaveBeenCalledWith('1', {
        key: pendingFile.filePath,
        isPublic: true,
      });
      expect(fileRepository.softDelete).toHaveBeenCalledWith('file-1');
      expect(fileRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('발급자가 아니면 거부한다', async () => {
      await expect(service.confirmUpload('file-1', 'other-user')).rejects.toThrow(ForbiddenError);
    });

    it('없는 파일이거나 삭제된 파일이면 404', async () => {
      fileRepository.findById.mockResolvedValue(undefined);
      await expect(service.confirmUpload('nope', 'user-1')).rejects.toThrow(NotFoundError);

      fileRepository.findById.mockResolvedValue({ ...pendingFile, status: 'deleted' });
      await expect(service.confirmUpload('file-1', 'user-1')).rejects.toThrow(NotFoundError);
    });

    it('이미 active 면 다시 검사하지 않고 같은 응답을 돌려준다', async () => {
      fileRepository.findById.mockResolvedValue({ ...pendingFile, status: 'active' });

      const result = await service.confirmUpload('file-1', 'user-1');

      expect(result.status).toBe('active');
      expect(directPort.headObject).not.toHaveBeenCalled();
      expect(fileRepository.updateStatus).not.toHaveBeenCalled();
    });
  });

  describe('컨텍스트별 올릴 수 있는 사람', () => {
    const dto = { contextId: 'banner-image', fileName: 'a.webp', size: 1000, mimeType: 'image/webp' };

    it('고객은 관리자 화면용 컨텍스트에 올리지 못한다 (직접 업로드·프록시 업로드 모두)', async () => {
      await expect(service.presignUpload(dto, customer, '1')).rejects.toThrow(ForbiddenError);
      await expect(
        service.uploadFile(
          { buffer: Buffer.from('x'), size: 1, mimetype: 'image/png', originalname: 'a.png' } as Express.Multer.File,
          { contextId: 'banner-image' },
          customer,
          '1',
        ),
      ).rejects.toThrow(ForbiddenError);
      expect(fileRepository.create).not.toHaveBeenCalled();
    });

    it('고객은 쇼핑몰이 쓰는 컨텍스트에는 올린다', async () => {
      fileContextRepository.findById.mockResolvedValue({ ...imageContext, id: 'review-media' });

      await expect(service.presignUpload({ ...dto, contextId: 'review-media' }, customer, '1')).resolves.toBeDefined();
    });
  });
});
