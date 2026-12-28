/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

let mockStage: string | null = null;
let mockAttention: number | undefined;
let mockQuery = '';
const mockReplace = jest.fn();
jest.mock('next/navigation', () => ({
  useSearchParams: () => {
    const params = new URLSearchParams();
    if (mockStage !== null) {
      params.set('stage', mockStage);
    }
    new URLSearchParams(mockQuery).forEach((v, k) => params.set(k, v));

    return params;
  },
  usePathname: () => '/order/stall-board',
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: 'user-a' } }),
}));
jest.mock('@/lib/services/orders/queries', () => ({
  useOrderProgressSummary: () => ({
    data: undefined,
    isError: false,
  }),
}));
jest.mock('@/lib/services/channel/queries', () => ({
  useQuarantineSummary: () => ({ data: undefined }),
  useMismatchSummary: () => ({ data: undefined }),
}));
jest.mock('@/hooks/use-permission', () => ({
  useCan: () => ({ status: 'ready', allowed: true }),
}));
jest.mock('@/components/auth/can', () => ({
  CanOpen: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/features/main/read-gate', () => ({
  useReadGate: () => ({ enabled: false }),
}));
jest.mock('@/lib/services/orders/carrier-tracking', () => ({
  useCarrierTrackingAttention: () => ({
    data:
      mockAttention === undefined ? undefined : { attention: mockAttention },
    isError: false,
  }),
}));
jest.mock('@/features/order/carrier-tracking/carrier-attention-panel', () => ({
  CarrierAttentionPanel: () => <div data-testid="carrier-panel" />,
}));
jest.mock('@/lib/services/wallet/queries', () => ({
  usePendingRefunds: () => ({ data: undefined }),
}));
jest.mock('../components/group-band', () => ({
  GroupBand: (p: {
    selectedStage: string;
    onSelectStage: (stage: 'reserve') => void;
    cells: { key: string; open: number | null }[];
  }) => (
    <div data-testid="group-band">
      {p.selectedStage}
      <button type="button" onClick={() => p.onSelectStage('reserve')}>
        단계
      </button>
      <span data-testid="cs-open">
        {String(p.cells.find((c) => c.key === 'cancel_request')?.open)}
      </span>
    </div>
  ),
}));
jest.mock('../components/stage-orders', () => {
  const React = jest.requireActual<typeof import('react')>('react');

  return {
    StageOrders: (p: {
      stage: string;
      filters: { stuck: boolean };
      onFilters: (change: { stuck?: boolean; state?: string }) => void;
    }) => {
      const [text, setText] = React.useState('');

      return (
        <div data-testid="stage-orders">
          {p.stage}
          <input
            type="checkbox"
            aria-label="갇힘만"
            checked={p.filters.stuck}
            onChange={(e) => p.onFilters({ stuck: e.target.checked })}
          />
          <button
            type="button"
            onClick={() => p.onFilters({ state: 'created' })}
          >
            칩
          </button>
          <input
            aria-label="필터"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
      );
    },
  };
});

import StallBoardTemplate from './index';

beforeEach(() => {
  mockQuery = '';
  mockReplace.mockClear();
});

describe('정체 보드 템플릿', () => {
  it('stage=track 이면 GroupBand 없이 4-2 발송 확인 제목과 탭을 그린다', () => {
    mockStage = 'track';
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    expect(
      screen.getByRole('heading', { level: 1, name: '4-2 발송 확인' })
    ).toBeTruthy();
    expect(screen.queryByTestId('group-band')).toBeNull();
    expect(
      screen.getByText('STEP 4. 상품발송 단계 /', { exact: false })
    ).toBeTruthy();
  });

  it('확인할 송장이 있거나 읽는 중이면 택배사 확인 탭이 먼저고 목록은 숨긴다', () => {
    mockStage = 'track';
    mockAttention = 2;
    render(<StallBoardTemplate />);

    expect(
      screen
        .getByRole('tab', { name: /택배사 확인 필요/ })
        .getAttribute('aria-selected')
    ).toBe('true');
    expect(screen.getAllByTestId('carrier-panel')).toHaveLength(1);
    expect(
      screen
        .getByTestId('stage-orders')
        .closest('[role="tabpanel"]')
        ?.hasAttribute('hidden')
    ).toBe(true);
  });

  it('확인할 송장이 0이면 배송 중인 주문 탭이 먼저다', () => {
    mockStage = 'track';
    mockAttention = 0;
    render(<StallBoardTemplate />);

    expect(
      screen
        .getByRole('tab', { name: /배송 중인 주문/ })
        .getAttribute('aria-selected')
    ).toBe('true');
    expect(screen.getByTestId('stage-orders').textContent).toContain('track');
    expect(screen.getAllByTestId('carrier-panel')).toHaveLength(1);
    expect(
      screen
        .getByTestId('carrier-panel')
        .closest('[role="tabpanel"]')
        ?.hasAttribute('hidden')
    ).toBe(true);
  });

  it('탭을 누르면 바꾸고 그 선택이 남는다', async () => {
    mockStage = 'track';
    mockAttention = 0;
    render(<StallBoardTemplate />);

    await userEvent.click(
      screen.getByRole('tab', { name: /택배사 확인 필요/ })
    );

    expect(screen.getAllByTestId('carrier-panel')).toHaveLength(1);
    expect(
      screen
        .getByTestId('stage-orders')
        .closest('[role="tabpanel"]')
        ?.hasAttribute('hidden')
    ).toBe(true);
  });

  it('탭을 오가도 목록의 상태가 남고 탭과 패널이 이어진다', async () => {
    mockStage = 'track';
    mockAttention = 0;
    render(<StallBoardTemplate />);

    await userEvent.type(screen.getByLabelText('필터'), '쿠팡');
    await userEvent.click(
      screen.getByRole('tab', { name: /택배사 확인 필요/ })
    );
    await userEvent.click(screen.getByRole('tab', { name: /배송 중인 주문/ }));

    expect(screen.getByLabelText<HTMLInputElement>('필터').value).toBe('쿠팡');
    expect(
      screen
        .getByRole('tab', { name: /배송 중인 주문/ })
        .getAttribute('aria-controls')
    ).toBe(screen.getByTestId('stage-orders').closest('[role="tabpanel"]')?.id);
  });

  it('stage 가 없으면 GroupBand 와 정체 보드 제목을 그린다', () => {
    mockStage = null;
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    expect(
      screen.getByRole('heading', { level: 1, name: '정체 보드' })
    ).toBeTruthy();
    expect(screen.getByTestId('group-band')).toBeTruthy();
  });

  it('stage=reserve 에서도 정체 보드다', () => {
    mockStage = 'reserve';
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    expect(screen.getByTestId('group-band').textContent).toContain('reserve');
    expect(screen.queryByText('4-2 발송 확인')).toBeNull();
  });

  it('요약을 읽기 전에는 CS 단계 칸도 건수를 모른다', () => {
    mockStage = 'cancel_request';
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    expect(screen.getByTestId('cs-open').textContent).toBe('null');
  });

  it('주소에 stuck=1 이 있으면 체크된 채로 뜬다', () => {
    mockStage = 'reserve';
    mockQuery = 'stuck=1';
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    expect(screen.getByLabelText<HTMLInputElement>('갇힘만').checked).toBe(
      true
    );
  });

  it('칩을 고르면 지금 주소에 더해 replace 한다', async () => {
    mockStage = 'reserve';
    mockQuery = 'stuck=1';
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    await userEvent.click(screen.getByRole('button', { name: '칩' }));

    expect(mockReplace).toHaveBeenLastCalledWith(
      '/order/stall-board?stage=reserve&state=created&stuck=1',
      { scroll: false }
    );
  });

  it('갇힘만을 켜고 끄면 각각 그 주소로 replace 한다', async () => {
    mockStage = 'reserve';
    mockAttention = undefined;
    const view = render(<StallBoardTemplate />);

    await userEvent.click(screen.getByLabelText('갇힘만'));

    expect(mockReplace).toHaveBeenLastCalledWith(
      '/order/stall-board?stage=reserve&stuck=1',
      { scroll: false }
    );

    mockQuery = 'stuck=1';
    view.rerender(<StallBoardTemplate />);
    await userEvent.click(screen.getByLabelText('갇힘만'));

    expect(mockReplace).toHaveBeenLastCalledWith(
      '/order/stall-board?stage=reserve',
      { scroll: false }
    );
  });

  it('기본 단계의 거르기를 모두 끄면 주소에 물음표가 남지 않는다', async () => {
    mockStage = null;
    mockQuery = 'stuck=1';
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    await userEvent.click(screen.getByLabelText('갇힘만'));

    expect(mockReplace).toHaveBeenLastCalledWith('/order/stall-board', {
      scroll: false,
    });
  });

  it('지금 단계를 다시 골라도 replace 하지 않는다', async () => {
    mockStage = 'reserve';
    mockQuery = 'stuck=1';
    mockAttention = undefined;
    render(<StallBoardTemplate />);

    await userEvent.click(screen.getByRole('button', { name: '단계' }));

    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('주소가 바뀌어 다시 그려지면 그 주소의 상태가 보인다', () => {
    mockStage = 'reserve';
    mockAttention = undefined;
    const view = render(<StallBoardTemplate />);

    expect(screen.getByLabelText<HTMLInputElement>('갇힘만').checked).toBe(
      false
    );

    mockQuery = 'stuck=1';
    view.rerender(<StallBoardTemplate />);

    expect(screen.getByLabelText<HTMLInputElement>('갇힘만').checked).toBe(
      true
    );
  });
});
