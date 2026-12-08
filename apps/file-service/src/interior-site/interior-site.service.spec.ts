import * as JSZip from 'jszip';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { InteriorSiteService } from './interior-site.service';
import { FileRepository } from '../shared/repositories/file.repository';
import { StorageService } from '../storage/storage.service';
import { INTERIOR_TOUR_SITE_CONTEXT_ID } from '../database/default-file-contexts';

const FILE_ID = 'file-1';
const TENANT = 'tenant-a';

function activeFile(overrides: Record<string, unknown> = {}) {
  return {
    id: FILE_ID,
    tenantId: TENANT,
    status: 'active',
    contextId: INTERIOR_TOUR_SITE_CONTEXT_ID,
    filePath: 'interior/site-archives/file-1.zip',
    originalName: 'tour.zip',
    size: 1234,
    ...overrides,
  };
}

async function zipOf(names: string[]): Promise<Buffer> {
  const zip = new JSZip();
  for (const name of names) zip.file(name, `body of ${name}`);

  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('InteriorSiteService', () => {
  let repo: { findById: jest.Mock };
  let storage: { read: jest.Mock; upload: jest.Mock };
  let service: InteriorSiteService;

  beforeEach(() => {
    repo = { findById: jest.fn() };
    storage = {
      read: jest.fn(),
      upload: jest.fn(async (_tenant: string, request: { key: string }) => ({
        url: `https://cdn.test/${request.key}`,
      })),
    };
    service = new InteriorSiteService(repo as unknown as FileRepository, storage as unknown as StorageService);
  });

  it('다른 종류 파일은 404', async () => {
    repo.findById.mockResolvedValue(activeFile({ contextId: 'interior-tour-photo' }));

    await expect(service.extract(FILE_ID, TENANT)).rejects.toBeInstanceOf(NotFoundError);
    expect(storage.read).not.toHaveBeenCalled();
  });

  it('다른 테넌트 파일은 404', async () => {
    repo.findById.mockResolvedValue(activeFile({ tenantId: 'tenant-b' }));

    await expect(service.extract(FILE_ID, TENANT)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('비활성 파일은 404', async () => {
    repo.findById.mockResolvedValue(activeFile({ status: 'deleted' }));

    await expect(service.extract(FILE_ID, TENANT)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('없는 파일은 404', async () => {
    repo.findById.mockResolvedValue(undefined);

    await expect(service.extract(FILE_ID, TENANT)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('푼 파일을 fileId 폴더 아래 공개로 올리고 index.html 주소를 돌려준다', async () => {
    repo.findById.mockResolvedValue(activeFile());
    storage.read.mockResolvedValue(await zipOf(['site/index.html', 'site/assets/a.png']));

    const result = await service.extract(FILE_ID, TENANT);

    expect(storage.read).toHaveBeenCalledWith(TENANT, { key: 'interior/site-archives/file-1.zip', isPublic: true });
    const uploaded = storage.upload.mock.calls.map(([, request]) => request);
    expect(uploaded.map((request) => request.key).sort()).toEqual([
      'interior/sites/file-1/assets/a.png',
      'interior/sites/file-1/index.html',
    ]);
    expect(uploaded.every((request) => request.isPublic === true)).toBe(true);
    expect(result).toEqual({
      siteUrl: 'https://cdn.test/interior/sites/file-1/index.html',
      fileName: 'tour.zip',
      sizeBytes: 1234,
    });
  });

  it('index.html 이 없으면 아무것도 올리지 않는다', async () => {
    repo.findById.mockResolvedValue(activeFile());
    storage.read.mockResolvedValue(await zipOf(['site/about.html']));

    await expect(service.extract(FILE_ID, TENANT)).rejects.toBeInstanceOf(BadRequestError);
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('푸는 중에 또 부르면 409 이고, 끝나면 다시 받는다', async () => {
    repo.findById.mockResolvedValue(activeFile());
    let release: (zip: Buffer) => void = () => undefined;
    storage.read.mockReturnValueOnce(new Promise<Buffer>((resolve) => (release = resolve)));

    const first = service.extract(FILE_ID, TENANT);

    await expect(service.extract(FILE_ID, TENANT)).rejects.toBeInstanceOf(ConflictError);

    release(await zipOf(['site/index.html']));
    await first;
    storage.read.mockResolvedValue(await zipOf(['site/index.html']));

    await expect(service.extract(FILE_ID, TENANT)).resolves.toMatchObject({ fileName: expect.any(String) });
  });

  it('실패해도 다음 요청을 막지 않는다', async () => {
    repo.findById.mockResolvedValue(activeFile());
    storage.read.mockResolvedValueOnce(await zipOf(['site/about.html']));

    await expect(service.extract(FILE_ID, TENANT)).rejects.toBeInstanceOf(BadRequestError);

    storage.read.mockResolvedValue(await zipOf(['site/index.html']));

    await expect(service.extract(FILE_ID, TENANT)).resolves.toMatchObject({ fileName: expect.any(String) });
  });
});
