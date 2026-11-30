/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';

let mockStage: string | null = null;
jest.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: () => mockStage }),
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
  useCarrierTrackingAttention: () => ({ data: undefined, isError: false }),
}));
jest.mock('@/lib/services/wallet/queries', () => ({
  usePendingRefunds: () => ({ data: undefined }),
}));
jest.mock('../components/stage-band', () => ({
  StageBand: (p: { selected: string }) => (
    <div data-testid="stage-band">{p.selected}</div>
  ),
}));
jest.mock('../components/stage-orders', () => ({
  StageOrders: (p: { stage: string }) => (
    <div data-testid="stage-orders">{p.stage}</div>
  ),
}));

import StallBoardTemplate from './index';

describe('정체 보드 템플릿', () => {
  it('stage=track 이면 StageBand 없이 4-4 발송 확인 제목과 추적 목록을 그린다', () => {
    mockStage = 'track';
    render(<StallBoardTemplate />);

    expect(
      screen.getByRole('heading', { level: 1, name: '4-4 발송 확인' })
    ).toBeTruthy();
    expect(screen.queryByTestId('stage-band')).toBeNull();
    expect(screen.getByTestId('stage-orders').textContent).toBe('track');
  });

  it('stage 가 없으면 StageBand 와 정체 보드 제목을 그린다', () => {
    mockStage = null;
    render(<StallBoardTemplate />);

    expect(
      screen.getByRole('heading', { level: 1, name: '정체 보드' })
    ).toBeTruthy();
    expect(screen.getByTestId('stage-band')).toBeTruthy();
  });

  it('stage=reserve 에서도 정체 보드다', () => {
    mockStage = 'reserve';
    render(<StallBoardTemplate />);

    expect(screen.getByTestId('stage-band').textContent).toBe('reserve');
    expect(screen.queryByText('4-4 발송 확인')).toBeNull();
  });
});
