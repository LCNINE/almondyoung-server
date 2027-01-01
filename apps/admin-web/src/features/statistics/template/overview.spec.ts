import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { authQueryKeys } from '@/lib/services/auth/query-keys';
import OverviewStatisticsTemplate from './overview';

const mockReturns = jest.fn();

jest.mock('@/lib/services/customer-returns', () => ({
  useCustomerReturns: (query: unknown, options: unknown) => {
    mockReturns(query, options);

    return { data: { total: 4 }, isLoading: false, isError: false };
  },
}));
jest.mock('next/navigation', () => ({
  usePathname: () => '/statistics',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

function render(permissions: readonly string[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(authQueryKeys.myPermissions(), {
    roles: [{ name: 'custom', displayName: '맞춤 역할' }],
    permissions: new Set(permissions),
    version: 'v1',
    landingPath: null,
  });

  try {
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(OverviewStatisticsTemplate)
      )
    );
  } finally {
    client.clear();
  }
}

describe('통계 개요의 반품·교환 접수', () => {
  beforeEach(() => mockReturns.mockClear());

  it('반품 조회 권한이 없으면 건수를 요청하지 않고 링크도 없다', () => {
    const html = render(['analytics.report.read']);

    expect(mockReturns).toHaveBeenCalledWith(expect.anything(), {
      enabled: false,
    });
    expect(html).not.toContain('/cs/return-exchange');
  });

  it('권한이 있으면 건수와 링크를 보인다', () => {
    const html = render(['analytics.report.read', 'order.claim.read']);

    expect(mockReturns).toHaveBeenCalledWith(expect.anything(), {
      enabled: true,
    });
    expect(html).toContain('/cs/return-exchange?bucket=open&amp;period=all');
  });
});
