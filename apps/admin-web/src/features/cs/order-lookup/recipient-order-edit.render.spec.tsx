/** @jest-environment jsdom */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RecipientOrderEditPanel } from './recipient-order-edit';

const mockPreview = jest.fn();
const mockApply = jest.fn();
const mockInvalidate = jest.fn();
const mockAmendments = jest.fn();
const mockShipments = jest.fn();

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: (...args: unknown[]) => mockInvalidate(...args),
  }),
}));

jest.mock('@/lib/services/orders/order-edit', () => ({
  usePreviewRecipientOrderEdit: () => ({
    mutateAsync: mockPreview,
    isPending: false,
  }),
  useApplyRecipientOrderEdit: () => ({
    mutateAsync: mockApply,
    isPending: false,
  }),
}));

jest.mock('@/lib/api/domains', () => ({
  orders: {
    amendments: {
      listForOrder: (...args: unknown[]) => mockAmendments(...args),
    },
    fulfillmentOrder: {
      getShipments: (...args: unknown[]) => mockShipments(...args),
    },
  },
}));

describe('CS 수령인 편집 화면', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInvalidate.mockResolvedValue(undefined);
    mockAmendments.mockResolvedValue([{ id: 'amendment-id' }]);
    mockShipments.mockResolvedValue([{ id: 'shipment-id', status: 'draft' }]);
    mockPreview.mockResolvedValue({
      kind: 'recipient',
      allowed: true,
      refusal: null,
      token: 'preview-token',
      effects: [{ text: '상자 2개에 함께 적용', tone: 'neutral' }],
    });
    mockApply.mockResolvedValue({
      amendmentId: 'amendment-id',
      status: 'applied',
    });
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      configurable: true,
      value: jest.fn(() => '4e8e3b7f-37df-41fb-a084-47915ba7b6cf'),
    });
  });

  it('미리보기 효과와 사유를 확인한 뒤 같은 편집을 적용하고 정정·상자를 다시 읽는다', async () => {
    render(
      <RecipientOrderEditPanel
        salesOrderId="order-id"
        fulfillmentOrderId="fo-id"
        onClose={jest.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText('공동현관 비밀번호만'));
    fireEvent.change(screen.getByLabelText('새 공동현관 비밀번호'), {
      target: { value: '#9999' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경 미리보기' }));

    await screen.findByText('상자 2개에 함께 적용');
    expect(mockPreview).toHaveBeenCalledWith({
      salesOrderId: 'order-id',
      edit: { kind: 'recipient', entrancePassword: '#9999' },
    });

    fireEvent.change(screen.getByLabelText('작업 사유'), {
      target: { value: '고객 요청' },
    });
    fireEvent.click(screen.getByRole('button', { name: '영향 확인 후 적용' }));

    await waitFor(() =>
      expect(mockAmendments).toHaveBeenCalledWith('order-id')
    );
    expect(mockShipments).toHaveBeenCalledWith('fo-id');
    expect(mockApply).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          previewToken: 'preview-token',
          edit: { kind: 'recipient', entrancePassword: '#9999' },
          reason: '고객 요청',
        }),
        idempotencyKey: '4e8e3b7f-37df-41fb-a084-47915ba7b6cf',
      })
    );
    expect(screen.queryByText('#9999')).toBeNull();
  });

  it('응답이 유실되면 같은 키·본문만 재시도한다', async () => {
    mockApply.mockRejectedValueOnce(new Error('network'));

    render(
      <RecipientOrderEditPanel
        salesOrderId="order-id"
        fulfillmentOrderId="fo-id"
        onClose={jest.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText('공동현관 비밀번호만'));
    fireEvent.change(screen.getByLabelText('새 공동현관 비밀번호'), {
      target: { value: '#9999' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경 미리보기' }));
    await screen.findByText('상자 2개에 함께 적용');
    fireEvent.change(screen.getByLabelText('작업 사유'), {
      target: { value: '고객 요청' },
    });
    fireEvent.click(screen.getByRole('button', { name: '영향 확인 후 적용' }));

    await screen.findByText(/적용 응답을 확인하지 못했습니다/);
    expect(
      (screen.getByRole('button', { name: '닫기' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: '같은 요청으로 결과 확인' })
    );

    await waitFor(() => expect(mockApply).toHaveBeenCalledTimes(2));
    expect(mockApply.mock.calls[1][0]).toBe(mockApply.mock.calls[0][0]);
  });

  it('같은 키의 첫 적용이 진행 중이면 새 키를 만들지 않고 같은 명령으로 확인한다', async () => {
    mockApply
      .mockRejectedValueOnce(new Error('network'))
      .mockRejectedValueOnce({
        statusCode: 409,
        response: { code: 'FULFILLMENT_COMMAND_IN_PROGRESS' },
      });

    render(
      <RecipientOrderEditPanel
        salesOrderId="order-id"
        fulfillmentOrderId="fo-id"
        onClose={jest.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText('공동현관 비밀번호만'));
    fireEvent.change(screen.getByLabelText('새 공동현관 비밀번호'), {
      target: { value: '#9999' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경 미리보기' }));
    await screen.findByText('상자 2개에 함께 적용');
    fireEvent.change(screen.getByLabelText('작업 사유'), {
      target: { value: '고객 요청' },
    });
    fireEvent.click(screen.getByRole('button', { name: '영향 확인 후 적용' }));

    await screen.findByText(/적용 응답을 확인하지 못했습니다/);
    expect(
      (screen.getByRole('button', { name: '닫기' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);

    fireEvent.click(
      screen.getByRole('button', { name: '같은 요청으로 결과 확인' })
    );

    await waitFor(() => expect(mockApply).toHaveBeenCalledTimes(2));
    await screen.findByText(/적용 응답을 확인하지 못했습니다/);
    expect(mockApply.mock.calls[1][0]).toBe(mockApply.mock.calls[0][0]);

    fireEvent.click(screen.getByRole('button', { name: '영향 확인 후 적용' }));
    expect(mockApply).toHaveBeenCalledTimes(2);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', { name: '같은 요청으로 결과 확인' })
    );

    await waitFor(() => expect(mockApply).toHaveBeenCalledTimes(3));
    expect(mockApply.mock.calls[2][0]).toBe(mockApply.mock.calls[0][0]);
    expect(globalThis.crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('#9999')).toBeNull();
  });

  it('서버가 거절한 미리보기는 적용 버튼을 열지 않는다', async () => {
    mockPreview.mockResolvedValueOnce({
      kind: 'recipient',
      allowed: false,
      refusal: {
        code: 'ORDER_EDIT_BOX_NOT_DRAFT',
        message: '작성 중인 상자만 바꿀 수 있습니다.',
      },
      token: null,
      effects: [],
    });

    render(
      <RecipientOrderEditPanel
        salesOrderId="order-id"
        fulfillmentOrderId="fo-id"
        onClose={jest.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText('공동현관 비밀번호만'));
    fireEvent.change(screen.getByLabelText('새 공동현관 비밀번호'), {
      target: { value: '#9999' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경 미리보기' }));

    await screen.findByText('작성 중인 상자만 바꿀 수 있습니다.');
    expect(
      screen.queryByRole('button', { name: '영향 확인 후 적용' })
    ).toBeNull();
    expect(mockApply).not.toHaveBeenCalled();
  });
});
