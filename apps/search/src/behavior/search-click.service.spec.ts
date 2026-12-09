import { Logger } from '@nestjs/common';
import { SearchClickService } from './search-click.service';
import { SearchClickRepository } from './search-click.repository';

const dto = { searchId: 'a'.repeat(32), productId: 'pm_123', position: 3, section: 'main', kind: 'detail' } as const;

describe('SearchClickService', () => {
  let repository: { record: jest.Mock };
  let service: SearchClickService;

  beforeEach(() => {
    repository = { record: jest.fn().mockResolvedValue(undefined) };
    service = new SearchClickService(repository as unknown as SearchClickRepository);
  });

  afterEach(() => jest.useRealTimers());

  it('문서로 옮겨 저장한다', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-09T01:02:03.000Z'));
    await service.record(dto);
    expect(repository.record).toHaveBeenCalledWith({
      search_id: dto.searchId,
      product_id: 'pm_123',
      position: 3,
      section: 'main',
      kind: 'detail',
      clicked_at: '2026-12-09T01:02:03.000Z',
    });
  });

  it('저장이 실패해도 던지지 않는다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    repository.record.mockRejectedValue(new Error('opensearch down'));
    await expect(service.record(dto)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
