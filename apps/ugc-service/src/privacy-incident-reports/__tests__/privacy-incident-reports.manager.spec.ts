import { DbService } from '@app/db';
import { BadRequestError, TooManyRequestsError } from '@app/shared';
import { privacyIncidentReportImages, privacyIncidentReports, type UgcServiceSchema } from '../../db/schema';
import type { ReportFileClient } from '../clients/report-file.client';
import { PrivacyIncidentReportsManager } from '../privacy-incident-reports.manager';
import type { SubmitReportInput } from '../types';

const JPEG = (size = 1024) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4)]);
const PNG = (size = 1024) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size - 8)]);
const HEIC = () => Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypheic', 'latin1'), Buffer.alloc(64)]);
const MB = 1024 * 1024;

const input = (over: Partial<SubmitReportInput> = {}): SubmitReportInput => ({
  userId: null,
  name: '김원장',
  phoneNumber: '010-1234-5678',
  consent: true,
  images: [{ buffer: JPEG(), originalName: 'IMG_0001.jpg' }],
  ...over,
});

interface Options {
  phoneCount?: number;
  globalCount?: number;
  failUploadAt?: number;
  failInsert?: boolean;
  failRemove?: boolean;
}

const setup = (options: Options = {}) => {
  const reports: Record<string, unknown>[] = [];
  const images: Record<string, unknown>[] = [];
  const counts = [options.phoneCount ?? 0, options.globalCount ?? 0];
  const tx = {
    select: () => ({ from: () => ({ where: () => Promise.resolve([{ count: counts.shift() ?? 0 }]) }) }),
    insert: (table: unknown) => ({
      values: (value: Record<string, unknown> | Record<string, unknown>[]) => {
        if (options.failInsert) throw new Error('insert failed');
        if (table === privacyIncidentReports) {
          reports.push(value as Record<string, unknown>);
          return { returning: () => Promise.resolve([{ id: 'report-1' }]) };
        }
        if (table === privacyIncidentReportImages) images.push(...(value as Record<string, unknown>[]));
        return Promise.resolve();
      },
    }),
  };
  const db = { run: (fn: (t: unknown) => unknown) => fn(tx) } as unknown as DbService<UgcServiceSchema>;

  let uploads = 0;
  const files = {
    upload: jest.fn<Promise<string>, [Buffer, string, string]>(() => {
      uploads += 1;
      return options.failUploadAt === uploads
        ? Promise.reject(new Error('upload failed'))
        : Promise.resolve(`file-${uploads}`);
    }),
    remove: jest.fn<Promise<void>, [string]>(() =>
      options.failRemove ? Promise.reject(new Error('remove failed')) : Promise.resolve(),
    ),
  };
  const manager = new PrivacyIncidentReportsManager(db, files as unknown as ReportFileClient);
  const errorLog = jest.spyOn(manager['logger'], 'error').mockImplementation(() => undefined);
  return { manager, reports, images, files, errorLog };
};

describe('PrivacyIncidentReportsManager.submit', () => {
  it('캡처를 비공개로 올리고 제보와 이미지 행을 남긴다', async () => {
    const { manager, reports, images, files } = setup();

    const result = await manager.submit(
      input({
        userId: '11111111-1111-4111-8111-111111111111',
        damageDescription: ' 스팸 전화가 늘었습니다 ',
        images: [
          { buffer: JPEG(), originalName: '../../etc/passwd.jpg' },
          { buffer: PNG(), originalName: 'b.png' },
        ],
      }),
    );

    expect(result).toEqual({ id: 'report-1' });
    expect(files.upload.mock.calls.map(([, fileName, contentType]) => [fileName, contentType])).toEqual([
      ['capture-1.jpg', 'image/jpeg'],
      ['capture-2.png', 'image/png'],
    ]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      userId: '11111111-1111-4111-8111-111111111111',
      name: '김원장',
      phoneNumber: '01012345678',
      damageDescription: '스팸 전화가 늘었습니다',
    });
    expect(reports[0].consentedAt).toBeInstanceOf(Date);
    expect(images).toEqual([
      { reportId: 'report-1', fileId: 'file-1', sortOrder: 0 },
      { reportId: 'report-1', fileId: 'file-2', sortOrder: 1 },
    ]);
  });

  it('공백뿐인 피해 내용은 비우고 이름 앞뒤 공백은 자른다', async () => {
    const { manager, reports } = setup();

    await manager.submit(input({ name: '  김원장  ', damageDescription: '   ' }));

    expect(reports[0]).toMatchObject({ name: '김원장', damageDescription: null, userId: null });
  });

  it.each<[string, Partial<SubmitReportInput>]>([
    ['동의하지 않음', { consent: false }],
    ['이름 빈 값', { name: '   ' }],
    ['이름 51자', { name: '가'.repeat(51) }],
    ['휴대폰 번호가 아님', { phoneNumber: '02-123-4567' }],
    ['피해 내용 2,001자', { damageDescription: '가'.repeat(2001) }],
    ['이미지 0장', { images: [] }],
    ['이미지 4장', { images: [1, 2, 3, 4].map((n) => ({ buffer: JPEG(), originalName: `${n}.jpg` })) }],
    ['한 장이 4MB 초과', { images: [{ buffer: JPEG(4 * MB + 1), originalName: 'big.jpg' }] }],
    [
      '합계 4MB 초과',
      {
        images: [
          { buffer: JPEG(2 * MB), originalName: 'a.jpg' },
          { buffer: JPEG(2 * MB), originalName: 'b.jpg' },
          { buffer: JPEG(1024), originalName: 'c.jpg' },
        ],
      },
    ],
    ['HEIC 이미지', { images: [{ buffer: HEIC(), originalName: 'photo.jpg' }] }],
  ])('%s 이면 올리기 전에 거절한다', async (_label, over) => {
    const { manager, reports, files } = setup();

    await expect(manager.submit(input(over))).rejects.toBeInstanceOf(BadRequestError);

    expect(files.upload).not.toHaveBeenCalled();
    expect(reports).toHaveLength(0);
  });

  it('같은 번호의 다섯 번째 제보는 받는다', async () => {
    const { manager, reports } = setup({ phoneCount: 4 });

    await manager.submit(input());

    expect(reports).toHaveLength(1);
  });

  it('같은 번호의 여섯 번째 제보는 429 로 막고 올리지 않는다', async () => {
    const { manager, files, errorLog } = setup({ phoneCount: 5 });

    await expect(manager.submit(input())).rejects.toBeInstanceOf(TooManyRequestsError);

    expect(files.upload).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('전체 상한에 걸리면 429 로 막고 오류 로그를 남긴다', async () => {
    const { manager, files, errorLog } = setup({ globalCount: 1000 });

    await expect(manager.submit(input())).rejects.toBeInstanceOf(TooManyRequestsError);

    expect(files.upload).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledTimes(1);
  });

  it('캡처 하나가 올라가지 않으면 올라간 것을 지우고 행을 남기지 않는다', async () => {
    const { manager, reports, files } = setup({ failUploadAt: 2 });

    await expect(
      manager.submit(
        input({
          images: [
            { buffer: JPEG(), originalName: 'a.jpg' },
            { buffer: JPEG(), originalName: 'b.jpg' },
          ],
        }),
      ),
    ).rejects.toThrow('upload failed');

    expect(files.remove.mock.calls).toEqual([['file-1']]);
    expect(reports).toHaveLength(0);
  });

  it('저장이 실패하면 올린 캡처를 전부 지운다', async () => {
    const { manager, files } = setup({ failInsert: true });

    await expect(manager.submit(input())).rejects.toThrow('insert failed');

    expect(files.remove.mock.calls).toEqual([['file-1']]);
  });

  it('캡처 정리가 실패해도 원래 오류가 나간다', async () => {
    const { manager } = setup({ failInsert: true, failRemove: true });

    await expect(manager.submit(input())).rejects.toThrow('insert failed');
  });
});
