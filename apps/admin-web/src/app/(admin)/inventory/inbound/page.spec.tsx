import { redirect } from 'next/navigation';
import InventoryInboundPage from './page';

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    throw new Error('NEXT_REDIRECT');
  }),
}));

jest.mock('@/components/layout/route-guard', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/features/inventory/inbound/template', () => ({
  __esModule: true,
  default: () => null,
}));

const open = (params: Record<string, string>) =>
  InventoryInboundPage({ searchParams: Promise.resolve(params) });

beforeEach(() => jest.clearAllMocks());

describe('입고 대기 페이지', () => {
  it('옛 입고 이력 주소면 입출고 목록으로 보낸다', async () => {
    await expect(
      open({ tab: 'history', warehouseId: 'w-1', receiptId: 'r-1' })
    ).rejects.toThrow('NEXT_REDIRECT');

    expect(jest.mocked(redirect).mock.calls).toEqual([
      ['/inventory/status/events?warehouseId=w-1&receiptId=r-1'],
    ]);
  });

  it('다른 주소면 입고 대기를 보인다', async () => {
    const page = await open({ tab: 'pending' });

    expect(page.props.screen).toBe('/inventory/inbound');
    expect(redirect).not.toHaveBeenCalled();
  });
});
