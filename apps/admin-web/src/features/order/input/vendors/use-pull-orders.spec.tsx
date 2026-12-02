/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { CustomError } from '@/lib/api/customError';
import type { OrderCollectionStatus } from '@/lib/api/domains/channel/order-collection.client';
import { usePullOrders } from './use-pull-orders';

const mockRun = jest.fn();
const mockRefresh = jest.fn();
let mockStatus: { data: OrderCollectionStatus[]; dataUpdatedAt: number };

jest.mock('@/lib/services/channel/mutations', () => ({
  useRunOrderCollection: () => ({ mutateAsync: mockRun }),
}));
jest.mock('@/lib/services/channel/queries', () => ({
  useOrderCollectionStatus: () => mockStatus,
}));
jest.mock('@/lib/services/orders/order-inputs', () => ({
  useRefreshOrderInputs: () => mockRefresh,
}));

const row = (
  over: Partial<OrderCollectionStatus> = {}
): OrderCollectionStatus => ({
  channel: 'naver',
  active: true,
  running: false,
  lastRunAt: null,
  lastSuccessAt: null,
  status: 'success',
  lastErrorMessage: null,
  quarantined: 0,
  ...over,
});

beforeEach(() => {
  mockRun.mockReset().mockResolvedValue({ result: 'accepted' });
  mockRefresh.mockReset();
  mockStatus = { data: [row()], dataUpdatedAt: 0 };
});

describe('자동가져오기', () => {
  it('누른 뒤에 읽은 상태에서 끝났을 때만 끝났다고 알린다', async () => {
    const { result, rerender } = renderHook(() => usePullOrders());

    await act(async () => result.current.pull(['naver']));
    expect(result.current.isPulling('naver')).toBe(true);
    expect(result.current.outcomes).toEqual([]);

    mockStatus = {
      data: [row({ running: true, status: 'in_progress' })],
      dataUpdatedAt: Date.now() + 1,
    };
    rerender();
    expect(result.current.isPulling('naver')).toBe(true);

    mockStatus = {
      data: [row({ status: 'failed', lastErrorMessage: '키 확인' })],
      dataUpdatedAt: Date.now() + 2,
    };
    rerender();
    expect(result.current.isPulling('naver')).toBe(false);
    expect(result.current.outcomes).toEqual([
      { ok: false, text: '아몬드영 스마트스토어 : 키 확인' },
    ]);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it('진행 중에 다시 눌러도 한 번만 보낸다', async () => {
    const { result } = renderHook(() => usePullOrders());

    await act(async () => {
      result.current.pull(['naver']);
      result.current.pull(['naver']);
    });

    expect(mockRun).toHaveBeenCalledTimes(1);
  });

  it('시작하지 못하면 까닭을 알리고 다시 누를 수 있다', async () => {
    mockRun.mockRejectedValue(
      new CustomError({ message: '비활성 판매채널', statusCode: 409 })
    );
    const { result } = renderHook(() => usePullOrders());

    await act(async () => result.current.pull(['naver']));

    expect(result.current.isPulling('naver')).toBe(false);
    expect(result.current.outcomes[0].ok).toBe(false);
    expect(result.current.outcomes[0].text).toContain('비활성 판매채널');
  });
});
