import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { authQueryKeys } from '@/lib/services/auth/query-keys';
import { permissionLabel } from '@/lib/auth/permission-labels';
import MainTemplate from './MainTemplate';

// The unrelated carousel cannot render in the backend Jest CommonJS transform.
jest.mock('@/features/main/quick-actions/QuickActionsCard', () => ({
  QuickActionsCard: () => null,
}));

// «오늘의 할 일» 큐 조회 — 넘긴 옵션(enabled)을 보려고 바꿔 둔다. 응답은 비어 있다.
function mockQueue() {
  return jest.fn(() => ({ data: undefined, isLoading: false, isError: false }));
}
jest.mock('@/lib/services/orders', () => ({ ...jest.requireActual('@/lib/services/orders'), useOrderStats: mockQueue() }));
jest.mock('@/lib/services/wallet', () => ({
  ...jest.requireActual('@/lib/services/wallet'),
  usePendingBankTransfers: mockQueue(),
  useRefundRequests: mockQueue(),
  useCashReceiptAttentionCount: mockQueue(),
}));
jest.mock('@/lib/services/customer-returns', () => ({
  ...jest.requireActual('@/lib/services/customer-returns'),
  useCustomerReturns: mockQueue(),
}));
jest.mock('@/lib/services/qna', () => ({ ...jest.requireActual('@/lib/services/qna'), useQuestions: mockQueue() }));
jest.mock('@/lib/services/review', () => ({ ...jest.requireActual('@/lib/services/review'), useReviews: mockQueue() }));
jest.mock('@/lib/services/business-licenses', () => ({
  ...jest.requireActual('@/lib/services/business-licenses'),
  useBusinessLicenses: mockQueue(),
}));

jest.mock('@/lib/services/membership', () => ({
  ...jest.requireActual('@/lib/services/membership'),
  useMembershipMembers: mockQueue(),
}));

const QUEUE_HOOKS: ReadonlyArray<readonly [string, string]> = [
  ['@/lib/services/orders', 'useOrderStats'],
  ['@/lib/services/wallet', 'usePendingBankTransfers'],
  ['@/lib/services/wallet', 'useRefundRequests'],
  ['@/lib/services/wallet', 'useCashReceiptAttentionCount'],
  ['@/lib/services/membership', 'useMembershipMembers'],
  ['@/lib/services/customer-returns', 'useCustomerReturns'],
  ['@/lib/services/qna', 'useQuestions'],
  ['@/lib/services/review', 'useReviews'],
  ['@/lib/services/business-licenses', 'useBusinessLicenses'],
];

/** 렌더 동안 각 큐 훅이 받은 마지막 인자(옵션) — 호출이 여럿이면 전부 */
function queueOptions(): Array<{ hook: string; options: unknown }> {
  return QUEUE_HOOKS.flatMap(([path, hook]) => {
    const fn = (jest.requireMock(path) as Record<string, jest.Mock>)[hook];
    return fn.mock.calls.map((args: unknown[]) => ({ hook, options: args[args.length - 1] }));
  });
}

describe('admin home attendance placement', () => {
  it('renders the dashboard without a work card in the page structure at any viewport size', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });

    try {
      const html = renderToStaticMarkup(
        createElement(
          QueryClientProvider,
          { client },
          createElement(MainTemplate)
        )
      );

      expect(html).toContain('오늘의 할 일');
      expect(html).not.toContain('오늘의 근무');
      expect(html).not.toContain('/attendance');
    } finally {
      client.clear();
    }
  });
});

describe('admin home queues the viewer cannot read', () => {
  const render = (permissions: readonly string[]) => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    });
    client.setQueryData(authQueryKeys.myPermissions(), {
      roles: [{ name: 'custom', displayName: '맞춤 역할' }],
      permissions: new Set(permissions),
      version: 'v1',
      landingPath: null,
    });
    try {
      return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MainTemplate)));
    } finally {
      client.clear();
    }
  };
  const QUEUE_PERMISSIONS = [
    'order.order.read',
    'order.claim.read',
    'payment.payment.read',
    'payment.refund.read',
    'membership.billing.read',
    'membership.member.read',
    'cs.inquiry.read',
    'cs.review.read',
    'customer.profile.read',
  ];

  it('shows «가림» with the missing permission for every queue a statistics-only role cannot read', () => {
    const html = render(['analytics.report.read']);
    // 주문 통계 칩 3 · 반품 2 · 입금 · 환불 · 현금영수증 · 문의 · 리뷰 · 사업자 (교환 칩은 K8 PR 10 에서 걷었다)
    expect(html.match(/>가림</g)).toHaveLength(11);
    for (const key of QUEUE_PERMISSIONS.filter((permission) => !permission.startsWith('membership.'))) {
      expect(html).toContain(`${permissionLabel(key)} 권한이 있어야 보입니다`);
    }
  });

  beforeEach(() => jest.clearAllMocks());

  it('does not request a queue the role cannot read', () => {
    render(['analytics.report.read']);
    const calls = queueOptions();
    expect(calls.length).toBeGreaterThanOrEqual(QUEUE_HOOKS.length);
    for (const [, hook] of QUEUE_HOOKS) expect(calls.some((c) => c.hook === hook)).toBe(true);
    for (const call of calls) expect(call).toEqual({ hook: call.hook, options: { enabled: false } });
  });

  it.each([
    ['order.order.read', ['useOrderStats']],
    ['payment.payment.read', ['usePendingBankTransfers', 'useCashReceiptAttentionCount']],
    ['payment.refund.read', ['useRefundRequests']],
    ['order.claim.read', ['useCustomerReturns']],
    ['cs.inquiry.read', ['useQuestions']],
    ['cs.review.read', ['useReviews']],
    ['customer.profile.read', ['useBusinessLicenses']],
  ])('opens only the queue %s unlocks (%s)', (permission, hooks) => {
    render(['analytics.report.read', permission]);
    for (const call of queueOptions()) {
      const opened = hooks.includes(call.hook) || (permission === 'order.claim.read' && /Return/.test(call.hook));
      expect(call).toEqual({ hook: call.hook, options: { enabled: opened } });
    }
  });

  it('requests every queue for a role that reads them', () => {
    render(['analytics.report.read', ...QUEUE_PERMISSIONS]);
    for (const call of queueOptions()) expect(call).toEqual({ hook: call.hook, options: { enabled: true } });
  });

  it('hides nothing for a role that reads every queue', () => {
    const html = render(['analytics.report.read', ...QUEUE_PERMISSIONS]);
    expect(html).not.toMatch(/>가림</);
  });
});

describe('admin home cash receipt chip', () => {
  it('main chip links to /payments/cash-receipts with count', () => {
    const wallet = jest.requireMock('@/lib/services/wallet') as Record<string, jest.Mock>;
    wallet.useCashReceiptAttentionCount.mockReturnValue({ data: { count: 3 }, isLoading: false, isError: false });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    });
    client.setQueryData(authQueryKeys.myPermissions(), {
      roles: [{ name: 'custom', displayName: '맞춤 역할' }],
      permissions: new Set(['analytics.report.read', 'payment.payment.read']),
      version: 'v1',
      landingPath: null,
    });

    try {
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MainTemplate)));

      expect(html).toContain('현금영수증');
      expect(html).toContain('확인 필요');
      expect(html).toMatch(/aria-label="현금영수증 3건 목록 보기"[^>]*href="\/payments\/cash-receipts"/);
    } finally {
      client.clear();
      wallet.useCashReceiptAttentionCount.mockReset();
      wallet.useCashReceiptAttentionCount.mockImplementation(() => ({ data: undefined, isLoading: false, isError: false }));
    }
  });
});

describe('admin home return chip', () => {
  it('links each count to the list with the same conditions', () => {
    const returns = jest.requireMock('@/lib/services/customer-returns') as Record<string, jest.Mock>;
    returns.useCustomerReturns.mockReturnValue({ data: { total: 7, attentionCount: 2 }, isLoading: false, isError: false });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
    });
    client.setQueryData(authQueryKeys.myPermissions(), {
      roles: [{ name: 'custom', displayName: '맞춤 역할' }],
      permissions: new Set(['analytics.report.read', 'order.claim.read']),
      version: 'v1',
      landingPath: null,
    });

    try {
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(MainTemplate)));

      expect(html).toContain('href="/cs/return-exchange?bucket=open&amp;period=all"');
      expect(html).toContain('href="/cs/return-exchange?bucket=attention&amp;period=all"');
    } finally {
      client.clear();
      returns.useCustomerReturns.mockReset();
      returns.useCustomerReturns.mockImplementation(() => ({ data: undefined, isLoading: false, isError: false }));
    }
  });
});
