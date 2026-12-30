import { InteriorQuoteFileCleaner } from './interior-quote-file.cleaner';

it('6개월 지난 자료를 원본까지 지우고, 원본을 못 지운 것은 행을 남긴다', async () => {
  const file = (id: string) => ({ id, tenantId: '1', filePath: `k/${id}`, isPublic: false });
  const repo = {
    findCreatedBefore: jest.fn().mockResolvedValue([file('a'), file('b')]),
    hardDelete: jest.fn().mockResolvedValue(undefined),
  };
  const storage = { delete: jest.fn().mockRejectedValueOnce(new Error('s3')).mockResolvedValue(undefined) };

  await new InteriorQuoteFileCleaner(repo as never, storage as never).sweep(new Date('2026-12-30T00:00:00Z'));

  expect(repo.findCreatedBefore).toHaveBeenCalledWith(
    'interior-quote-file',
    new Date('2026-06-30T00:00:00Z'),
    expect.any(Number),
  );
  expect(storage.delete).toHaveBeenCalledTimes(2);
  expect(repo.hardDelete.mock.calls).toEqual([['b']]);
});
