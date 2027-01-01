/**
 * @jest-environment jsdom
 */
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import ChannelListingsTemplate from './index';

const mockListVariants = jest.fn();
const mockStockIssues = jest.fn();
let mockPermissions: string[] = [];

jest.mock('@/lib/services/products', () => {
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  const mutation = () => ({ mutateAsync: jest.fn() });

  return {
    useActiveChannels: () => ({
      data: [
        { id: 'ch-naver', site: 'naver', name: '스마트스토어' },
        { id: 'ch-coupang', site: 'coupang', name: '쿠팡' },
      ],
    }),
    useCategoryTree: () => ({ data: { categories: [] } }),
    useChannelVariantList: (query: unknown) =>
      useQuery({
        queryKey: ['variants', query],
        queryFn: () => mockListVariants(query),
      }),
    useCreateChannelListing: mutation,
    useUpdateChannelListing: mutation,
    useDeactivateChannelListing: mutation,
    useDeleteChannelListing: mutation,
  };
});
jest.mock('@/lib/api/domains/channel/market-stock-issues.client', () => ({
  marketStockIssuesClient: { list: () => mockStockIssues() },
}));
jest.mock('@/lib/services/orders', () => ({
  useChannelChanges: () => ({ data: undefined }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    can: (keys: string[]) => keys.every((key) => mockPermissions.includes(key)),
    canRun: () => false,
  }),
}));
jest.mock('@/lib/api/domains/channel/order-collection-failures.client', () => ({
  orderCollectionFailuresClient: { count: async () => 0 },
}));
jest.mock('@/lib/api/domains/products/channel-listings.client', () => ({
  channelListingsClient: {},
}));
jest.mock('../components/channel-listing-form-dialog', () => ({
  ChannelListingFormDialog: () => null,
}));
jest.mock('@/features/mall/quarantine/components/quarantine-table', () => ({
  QuarantineTable: () => null,
}));
jest.mock(
  '@/features/mall/pending-changes/components/pending-changes-table',
  () => ({ PendingChangesTable: () => null })
);

const row = (channelItemId: string) => ({
  variantId: `v-${channelItemId}`,
  masterId: `m-${channelItemId}`,
  productName: `상품 ${channelItemId}`,
  optionName: null,
  variantCode: null,
  basePrice: 1000,
  sellableQuantity: 3,
  soldOut: false,
  productCreatedAt: '2027-01-01T00:00:00.000Z',
  listing: {
    id: `l-${channelItemId}`,
    channelItemId,
    channelItemName: null,
    channelOptionName: null,
    channelPrice: null,
    channelProductUrl: null,
    isActive: true,
  },
});
const ISSUES = [
  {
    channel: 'naver',
    channelItemId: 'n2',
    sendError: '이 상품에 없는 옵션입니다',
    stuckOrderIds: [],
  },
  {
    channel: 'naver',
    channelItemId: 'n99',
    sendError: null,
    stuckOrderIds: ['o1'],
  },
  {
    channel: 'coupang',
    channelItemId: 'n1',
    sendError: '쿠팡 400',
    stuckOrderIds: [],
  },
];

function renderTemplate() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <ChannelListingsTemplate />
    </QueryClientProvider>
  );
}

describe('채널 노출 관리 — 재고 전송 문제', () => {
  beforeEach(() => {
    mockPermissions = ['channel.account.read'];
    mockStockIssues.mockReset().mockResolvedValue(ISSUES);
    mockListVariants
      .mockReset()
      .mockImplementation(async (query: { keyword?: string }) => {
        const items = (query.keyword ? [query.keyword] : ['n1', 'n2']).map(row);

        return { items, total: items.length, unlinkedCount: 0 };
      });
  });
  afterEach(cleanup);

  it('문제가 있는 줄 아래에만 이유를 보인다 — 다른 마켓의 같은 번호는 섞이지 않는다', async () => {
    renderTemplate();

    const reason = await screen.findByText(
      '재고 전송 실패: 이 상품에 없는 옵션입니다'
    );
    const rows = screen.getAllByRole('row');
    const at = rows.findIndex((item) => item.contains(reason));
    expect(rows[at - 1].textContent).toContain('상품 n2');
    expect(screen.queryByText(/쿠팡 400/)).toBeNull();
  });

  it('목록에서 고르면 다른 페이지의 상품도 바로 찾는다', async () => {
    const user = userEvent.setup();
    renderTemplate();

    await user.click(
      await screen.findByRole('button', { name: '재고 전송 문제 2' })
    );
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'n99' })
    );

    await screen.findByText('상품 n99');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockListVariants).toHaveBeenLastCalledWith(
      expect.objectContaining({
        salesChannelId: 'ch-naver',
        keywordType: 'channel_item_id',
        keyword: 'n99',
        offset: 0,
      })
    );
    // 위쪽 검색 조건도 지금 보이는 목록과 같아야 한다
    expect(screen.getByLabelText<HTMLInputElement>('검색어').value).toBe('n99');
  });

  it('문제가 없으면 아무 표시도 없다', async () => {
    mockStockIssues.mockResolvedValue([]);
    renderTemplate();

    await screen.findByText('상품 n1');
    await waitFor(() => expect(mockStockIssues).toHaveBeenCalled());
    expect(screen.queryByText(/재고 전송/)).toBeNull();
  });

  it('못 읽으면 «문제 없음»으로 보이지 않는다', async () => {
    mockStockIssues.mockRejectedValue(new Error('502'));
    renderTemplate();

    expect(
      await screen.findByText('재고 전송 문제를 불러오지 못했습니다.')
    ).toBeTruthy();
  });

  it('판매처 조회 권한이 없으면 묻지 않는다', async () => {
    mockPermissions = [];
    renderTemplate();

    await screen.findByText('상품 n1');
    expect(mockStockIssues).not.toHaveBeenCalled();
    expect(screen.queryByText(/재고 전송/)).toBeNull();
  });
});
