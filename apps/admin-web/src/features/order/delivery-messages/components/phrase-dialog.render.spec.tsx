/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { PhraseDialog } from './phrase-dialog';

interface Callbacks {
  onSuccess?: () => void;
  onError?: (error: Error) => void;
}

const mockAdd = jest.fn<void, [string, Callbacks]>();
const mockRemove = jest.fn<void, [string, Callbacks]>();
const mockRefetch = jest.fn();
let mockPending = false;
let mockAllowed = true;
let mockPhrases: {
  data?: { id: string; phrase: string }[];
  isLoading: boolean;
};

jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: ReactNode }) =>
    mockAllowed ? children : null,
}));

jest.mock('@/lib/services/orders', () => ({
  getServerDenyMessage: (error: Error) => error.message,
  useHighlightPhrases: () => ({ ...mockPhrases, refetch: mockRefetch }),
  useAddHighlightPhrase: () => ({ mutate: mockAdd, isPending: mockPending }),
  useRemoveHighlightPhrase: () => ({ mutate: mockRemove, isPending: false }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockPending = false;
  mockAllowed = true;
  mockPhrases = {
    data: [
      { id: 'p-1', phrase: '빨리' },
      { id: 'p-2', phrase: '제조일' },
    ],
    isLoading: false,
  };
});

const open = () => {
  render(<PhraseDialog />);
  fireEvent.click(
    screen.getByRole('button', { name: '상세요구사항 특정문구 강조' })
  );
};

const input = () => screen.getByLabelText('추가할 문구');

const add = (value: string) => {
  fireEvent.change(input(), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: '추가' }));
};

describe('강조할 문구 창', () => {
  it('바꿀 수 없는 사람에게는 버튼을 보이지 않는다', () => {
    mockAllowed = false;
    render(<PhraseDialog />);

    expect(screen.queryByRole('button')).toBeNull();
  });

  it('지금 문구를 보이고 하나를 지운다', () => {
    open();

    expect(screen.getByRole('dialog', { name: '강조할 문구' })).toBeTruthy();
    expect(
      screen.getByText('이 문구가 들어간 요구사항을 강조합니다.')
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '제조일 지우기' }));

    expect(mockRemove.mock.calls[0][0]).toBe('p-2');
  });

  it('문구를 다듬어 넣고 성공하면 입력칸을 비운다', () => {
    mockAdd.mockImplementation((_phrase, { onSuccess }) => onSuccess?.());
    open();
    add('  문자   먼저 ');

    expect(mockAdd.mock.calls[0][0]).toBe('문자 먼저');
    expect(input()).toHaveProperty('value', '');
  });

  it('맞지 않는 문구는 보내지 않고 알린다', () => {
    open();
    add('1234');

    expect(mockAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(
      '문구에는 숫자, #, * 를 넣을 수 없습니다.'
    );
  });

  it('서버가 거절하면 이유를 보이고 입력은 남긴다', () => {
    mockAdd.mockImplementation((_phrase, { onError }) =>
      onError?.(new Error('이미 있는 문구입니다.'))
    );
    open();
    add('빨리');

    expect(screen.getByRole('alert').textContent).toBe('이미 있는 문구입니다.');
    expect(input()).toHaveProperty('value', '빨리');
  });

  it('처리하는 동안 누를 수 없다', () => {
    mockPending = true;
    open();

    for (const name of ['추가', '빨리 지우기', '제조일 지우기']) {
      expect(screen.getByRole('button', { name })).toHaveProperty(
        'disabled',
        true
      );
    }
  });

  it('문구가 없으면 알린다', () => {
    mockPhrases = { data: [], isLoading: false };
    open();
    expect(screen.getByText('강조할 문구가 없습니다.')).toBeTruthy();
  });

  it('불러오지 못하면 다시 불러온다', () => {
    mockPhrases = { isLoading: false };
    open();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('불러오는 동안 알린다', () => {
    mockPhrases = { isLoading: true };
    open();

    expect(screen.getByText('강조 문구를 불러오는 중입니다.')).toBeTruthy();
  });
});
