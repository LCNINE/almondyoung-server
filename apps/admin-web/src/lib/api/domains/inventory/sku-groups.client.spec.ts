import { client } from '../../client';
import { skuGroupsClient } from './sku-groups.client';

jest.mock('../../client', () => ({ client: { delete: jest.fn() } }));

const remove = jest.mocked(client.delete);

beforeEach(() => remove.mockReset());

it('빈 그룹만 지우는 요청은 requireEmpty 를 붙인다', async () => {
  await skuGroupsClient.deleteEmptySkuGroup('g/1');

  expect(remove.mock.calls).toEqual([
    [
      expect.stringMatching(
        /\/inventory\/sku-groups\/g%2F1\?requireEmpty=true$/
      ),
    ],
  ]);
});

it('기존 그룹 삭제는 그대로다', async () => {
  await skuGroupsClient.deleteSkuGroup('g-1');

  expect(remove.mock.calls).toEqual([
    [expect.stringMatching(/\/inventory\/sku-groups\/g-1$/)],
  ]);
});
