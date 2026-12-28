import { Test } from '@nestjs/testing';
import { parseMarkdown } from '@packages/product-description/testing/parse-markdown';
import { ProductDescriptionModule } from '../product-description.module';
import { loadMarkdownParser } from '../services/parse-markdown';

jest.mock('../services/parse-markdown', () => ({ loadMarkdownParser: jest.fn() }));

const load = jest.mocked(loadMarkdownParser);

async function start() {
  const module = await Test.createTestingModule({ imports: [ProductDescriptionModule] }).compile();

  await module.init();
  await module.close();
}

describe('ProductDescriptionModule', () => {
  beforeEach(() => load.mockReset());

  it('앱이 뜰 때 마크다운 파서를 불러온다', async () => {
    load.mockResolvedValue(parseMarkdown);

    await start();

    expect(load).toHaveBeenCalledTimes(1);
  });

  it('파서를 불러오지 못하면 까닭을 알리고 뜨지 않는다', async () => {
    const cause = new Error("Cannot find module 'unified'");
    load.mockRejectedValue(cause);

    await expect(start()).rejects.toMatchObject({
      message: expect.stringContaining('마크다운 파서를 불러오지 못해'),
      cause,
    });
  });
});
