/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CustomError } from '@/lib/api/customError';
import { stocksClient } from '@/lib/api/domains/inventory/stocks.client';
import type { StockEventDetailDto } from '@/lib/types/dto/inventory';
import {
  adjustEventDetail,
  stockEventDetail,
} from '../../utils/__fixtures__/stock-event-detail';
import { NoteDialog } from './note-dialog';

jest.mock('@/lib/api/domains/inventory/stocks.client', () => ({
  stocksClient: { getStockEvent: jest.fn(), updateStockEvent: jest.fn() },
}));

jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => (id: string | null | undefined) =>
    id === 'u-1' ? '김담당' : '',
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ can: () => mockAllowed }),
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const read = jest.mocked(stocksClient.getStockEvent);
const update = jest.mocked(stocksClient.updateStockEvent);
const onClose = jest.fn();
let client: QueryClient;

async function open(event: StockEventDetailDto = stockEventDetail()) {
  read.mockResolvedValue(event);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NoteDialog eventId={event.id} onClose={onClose} />
    </QueryClientProvider>
  );

  await screen.findByText('현재작업');
}

const memo = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', { name: '작업메모' });
const flag = () => screen.getByLabelText<HTMLSelectElement>('처리여부');
const submit = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: '확인' });

beforeEach(() => {
  jest.resetAllMocks();
  mockAllowed = true;
  update.mockResolvedValue(stockEventDetail());
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe('작업메모 창', () => {
  it('지금 메모와 완료한 메모를 쓴 사람과 함께 보인다', async () => {
    await open(
      stockEventDetail({
        memo: '상자 눌림',
        noteStatus: 'in_progress',
        notes: [
          {
            memo: '다시 셌어요',
            actorId: 'u-1',
            createdAt: '2026-12-27T01:05:00.000Z',
          },
          {
            memo: '모르는 사람',
            actorId: null,
            createdAt: '2026-12-26T01:05:00.000Z',
          },
        ],
      })
    );

    screen.getByRole('dialog', { name: '작업메모' });
    expect(memo().value).toBe('상자 눌림');
    expect(flag().value).toBe('in_progress');
    expect(
      screen
        .getAllByRole('cell')
        .slice(-8)
        .map((cell) => cell.textContent)
    ).toEqual([
      '다시 셌어요',
      '처리완료',
      '김담당',
      '2026-12-2710:05',
      '모르는 사람',
      '처리완료',
      '-',
      '2026-12-2610:05',
    ]);
  });

  it('완료한 메모가 없으면 없다고 말하고, 조정 사유는 읽을 수 있다', async () => {
    await open(adjustEventDetail());

    screen.getByText('작업메모가 없어요');
    screen.getByText('재고조정 · 실사 조정');
  });

  it('출고처럼 수정할 수 없는 기록에도 메모를 남긴다', async () => {
    await open(
      adjustEventDetail({
        type: 'out',
        transitionType: 'SHIP',
        editable: false,
        reason: null,
      })
    );
    await userEvent.type(memo(), '문 앞에 둠');
    await userEvent.click(submit());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).toEqual({
      eventId: 'e-1',
      idempotencyKey: expect.any(String),
      lastEditId: 'edit-1',
      seenMemo: null,
      seenNoteStatus: 'none',
      memo: '문 앞에 둠',
    });
  });

  it('처리완료인데 메모가 비면 저장할 수 없다', async () => {
    await open();
    await userEvent.selectOptions(flag(), '처리완료');

    screen.getByText('작업메모를 적어 주세요');
    expect(submit().disabled).toBe(true);
  });

  it('바꾼 것이 없으면 보내지 않고 닫는다', async () => {
    await open(stockEventDetail({ noteStatus: 'done' }));
    expect(flag().value).toBe('none');
    await userEvent.click(submit());

    expect(update).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('고칠 권한이 없으면 읽기만 한다', async () => {
    mockAllowed = false;
    await open(stockEventDetail({ memo: '상자 눌림' }));

    expect(memo().disabled).toBe(true);
    expect(flag().disabled).toBe(true);
    expect(submit().disabled).toBe(true);
  });

  it('먼저 고친 사람이 있으면 적은 메모를 남기고 새로 불러오게 한다', async () => {
    const message = '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요';

    update.mockRejectedValueOnce(
      new CustomError({ message, statusCode: 409, response: { message } })
    );
    await open();
    await userEvent.type(memo(), '적던 메모');
    await userEvent.click(submit());
    await screen.findByText(message);

    read.mockResolvedValue(
      stockEventDetail({ memo: '남의 메모', lastEditId: 'edit-2' })
    );
    await userEvent.click(
      screen.getByRole('button', { name: '새로 불러오기' })
    );
    await screen.findByText(/^새로 불러왔어요/);
    expect(memo().value).toBe('적던 메모');
    screen.getByText('지금 저장된 메모: 남의 메모');
  });

  it('완료할 때 화면에서 본 메모와 처리여부를 함께 보낸다', async () => {
    await open(stockEventDetail({ memo: '눌림', noteStatus: 'in_progress' }));
    await userEvent.selectOptions(flag(), '처리완료');
    await userEvent.click(submit());

    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).toMatchObject({
      noteStatus: 'done',
      seenMemo: '눌림',
      seenNoteStatus: 'in_progress',
    });
  });
});
