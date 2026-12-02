import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MenuItem } from '@/lib/utils/menu';

const mockSteps = jest.fn();
const mockBoard = jest.fn();
const mockPreparation = jest.fn();
const mockSuppliers = jest.fn();
const mockCarrier = jest.fn();
jest.mock('@/lib/services/orders', () => ({
  useOrderStepRemaining: () => mockSteps(),
  useConsolidationBoardCount: () => mockBoard(),
  useOutboundPreparationCounts: () => mockPreparation(),
  useSupplierQueue: () => mockSuppliers(),
}));
jest.mock('@/lib/services/orders/carrier-tracking', () => ({
  useCarrierTrackingSummary: () => mockCarrier(),
}));
jest.mock('@/lib/services/inventory/queries', () => ({
  useWarehouses: () => ({ data: [{ id: 'w1', name: '창고' }] }),
}));
jest.mock('@/hooks/use-permission', () => ({
  useCan: () => ({ status: 'ready', allowed: true }),
}));

import { StepDoneText, StepRemainingChip } from './order-step-remaining';

const item = (stepRemaining?: MenuItem['stepRemaining']): MenuItem => ({
  id: 'x',
  title: '자동매칭',
  stepRemaining,
});
const chip = (menu: MenuItem) =>
  renderToStaticMarkup(createElement(StepRemainingChip, { item: menu }));
const title = (menu: MenuItem) =>
  renderToStaticMarkup(
    createElement(StepDoneText, { item: menu, children: menu.title })
  );

describe('주문/출고 단계 메뉴의 남은 건수', () => {
  beforeEach(() => {
    mockSteps.mockReturnValue({ data: { matching: 5, outboundBatches: 0 } });
    mockBoard.mockReturnValue({ data: undefined });
  });

  it('남은 게 있으면 화면 단위로 칩을 달고 줄은 긋지 않는다', () => {
    expect(chip(item('matching'))).toContain('>5개<');
    expect(title(item('matching'))).not.toContain('line-through');
  });

  it('남은 게 0 이면 칩 없이 이름에 줄을 긋는다', () => {
    expect(chip(item('outboundBatches'))).toBe('');
    expect(title(item('outboundBatches'))).toContain('line-through');
  });

  it('아직 모르면 칩도 줄도 없다', () => {
    expect(chip(item('consolidation'))).toBe('');
    expect(title(item('consolidation'))).not.toContain('line-through');
  });

  it('단계가 아닌 메뉴는 그대로 둔다', () => {
    expect(chip(item())).toBe('');
    expect(title(item())).toBe('<span>자동매칭</span>');
  });

  it('송장은 출고불가를 빼고 장으로 센다', () => {
    mockPreparation.mockReturnValue({
      data: {
        buckets: [
          { bucket: 'ready', count: 2 },
          { bucket: 'unavailable', count: 9 },
          { bucket: 'partial', count: 1 },
        ],
      },
    });

    expect(chip(item('waybill'))).toContain('>3장<');
  });

  it('직배는 아직 넘기지 않은 상자만 센다', () => {
    mockSuppliers.mockReturnValue({
      data: [
        { pendingShipments: 2, forwardedShipments: 7 },
        { pendingShipments: 1, forwardedShipments: 0 },
      ],
    });

    expect(chip(item('directShip'))).toContain('>3건<');
  });

  it('발송 확인은 택배사 확인이 필요한 송장을 센다', () => {
    mockCarrier.mockReturnValue({ data: { attention: 0 } });

    expect(title(item('carrierCheck'))).toContain('line-through');
  });
});
