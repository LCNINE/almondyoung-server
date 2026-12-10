/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import type { WorkRow } from '../../utils/work-rows';
import { SmsDialog } from './sms-dialog';

const mockMutateAsync = jest.fn();

jest.mock('@/lib/services/sms-gate', () => ({
  useSendSmsGateMessage: () => ({
    isPending: false,
    mutateAsync: mockMutateAsync,
  }),
}));

jest.mock('sonner', () => ({
  toast: {
    error: jest.fn(),
    info: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
  },
}));

jest.mock('./list-dialog', () => ({
  ListDialog: ({
    children,
    footer,
  }: {
    children: ReactNode;
    footer: ReactNode;
  }) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}));

const selectedRows = [
  {
    orderId: 'order-1',
    memberId: 'member-1',
    customerName: '테스트 회원',
  } as WorkRow,
];

beforeEach(() => {
  jest.clearAllMocks();
});

it('대표번호 전송 요청은 발송 결과 확인을 안내한다', async () => {
  mockMutateAsync.mockResolvedValue({
    queued: [{ notificationId: 'notification-1', userId: 'member-1' }],
    skipped: [],
  });
  const onClose = jest.fn();

  render(<SmsDialog rows={selectedRows} onClose={onClose} />);

  expect(screen.getByText(/대표번호\(NHN\)로 보냅니다/)).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: '문자 내용' }), {
    target: { value: '안내 문자' },
  });
  fireEvent.click(screen.getByRole('button', { name: '1명에게 보내기' }));

  await waitFor(() => {
    expect(mockMutateAsync).toHaveBeenCalledWith({
      userIds: ['member-1'],
      content: '안내 문자',
      category: 'INFORMATIONAL',
      route: 'NHN',
    });
    expect(toast.info).toHaveBeenCalledWith(
      '1건의 문자 전송 요청을 처리했습니다. 발송 기록에서 상태를 확인해 주세요.'
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it('모두 제외되면 성공 안내를 띄우지 않는다', async () => {
  mockMutateAsync.mockResolvedValue({
    queued: [],
    skipped: [{ userId: 'member-1', reason: '등록된 휴대폰 번호가 없습니다' }],
  });

  render(<SmsDialog rows={selectedRows} onClose={jest.fn()} />);

  fireEvent.change(screen.getByRole('textbox', { name: '문자 내용' }), {
    target: { value: '안내 문자' },
  });
  fireEvent.click(screen.getByRole('button', { name: '1명에게 보내기' }));

  await waitFor(() => {
    expect(toast.warning).toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});
