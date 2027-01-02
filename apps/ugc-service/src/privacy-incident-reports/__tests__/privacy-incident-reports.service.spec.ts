import { NotFoundError } from '@app/shared';
import type { ReportFileClient } from '../clients/report-file.client';
import type { PrivacyIncidentReportsManager } from '../privacy-incident-reports.manager';
import type { PrivacyIncidentReportsReader } from '../privacy-incident-reports.reader';
import { PrivacyIncidentReportsService } from '../privacy-incident-reports.service';

const setup = (options: { ownsImage?: boolean; link?: { url: string; expiresAt: string } | null } = {}) => {
  const assertImageOf = jest.fn<Promise<void>, [string, string]>(() =>
    options.ownsImage === false ? Promise.reject(new NotFoundError('not this report')) : Promise.resolve(),
  );
  const downloadUrl = jest.fn<Promise<{ url: string; expiresAt: string } | null>, [string]>(() =>
    Promise.resolve(
      options.link === undefined ? { url: 'https://files.example/signed', expiresAt: 'soon' } : options.link,
    ),
  );
  const submit = jest.fn(() => Promise.resolve({ id: 'report-1' }));
  const service = new PrivacyIncidentReportsService(
    { submit } as unknown as PrivacyIncidentReportsManager,
    { assertImageOf } as unknown as PrivacyIncidentReportsReader,
    { downloadUrl } as unknown as ReportFileClient,
  );
  return { service, assertImageOf, downloadUrl };
};

describe('PrivacyIncidentReportsService', () => {
  it('접수 응답에는 접수 여부만 있다', async () => {
    const { service } = setup();

    const result = await service.submit({
      userId: null,
      name: '김원장',
      phoneNumber: '01012345678',
      consent: true,
      images: [],
    });

    expect(result).toEqual({ received: true });
  });

  it('그 제보의 캡처면 열람 링크를 내준다', async () => {
    const { service, assertImageOf, downloadUrl } = setup();

    await expect(service.imageLinkForAdmin('report-1', 'file-1')).resolves.toEqual({
      url: 'https://files.example/signed',
      expiresAt: 'soon',
    });
    expect(assertImageOf).toHaveBeenCalledWith('report-1', 'file-1');
    expect(downloadUrl).toHaveBeenCalledWith('file-1');
  });

  it('다른 제보의 캡처면 링크를 만들지 않는다', async () => {
    const { service, downloadUrl } = setup({ ownsImage: false });

    await expect(service.imageLinkForAdmin('report-1', 'file-of-other')).rejects.toBeInstanceOf(NotFoundError);
    expect(downloadUrl).not.toHaveBeenCalled();
  });

  it('file-service 에 파일이 없으면 NotFoundError', async () => {
    const { service } = setup({ link: null });

    await expect(service.imageLinkForAdmin('report-1', 'file-1')).rejects.toBeInstanceOf(NotFoundError);
  });
});
