import { forwardRequest } from '../../_lib/forward';
import { PUT } from './route';

jest.mock('next/server', () => ({ NextRequest: Request }), { virtual: true });
jest.mock('../../_lib/forward', () => ({ forwardRequest: jest.fn() }));

const forward = jest.mocked(forwardRequest);

async function timeoutOf(...path: string[]) {
  forward.mockClear();
  await PUT(expect.anything(), { params: Promise.resolve({ path }) });

  return forward.mock.calls[0][3]?.timeoutMs;
}

describe('core proxy PUT', () => {
  it('묶음 재고 연결만 55초까지 기다린다', async () => {
    expect(await timeoutOf('matchings', 'variants', 'bulk')).toBe(55_000);
  });

  it.each([
    [['matchings', 'v1']],
    [['matchings', 'variants', 'v1', 'stock-policy']],
    [['masters', 'm1', 'versions', 'ver1', 'variants', 'bulk']],
  ])('%j 는 기본 시간을 쓴다', async (path) => {
    expect(await timeoutOf(...path)).toBeUndefined();
  });
});
