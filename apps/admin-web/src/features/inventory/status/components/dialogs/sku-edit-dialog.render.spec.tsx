/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { CustomError } from '@/lib/api/customError';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { UNKNOWN_RESULT_MESSAGE } from '@/lib/api/transport-message';
import type { BarcodeDto } from '@/lib/types/dto/inventory';
import { sku, skuDetail } from '../../utils/__fixtures__/stock';
import { SkuEditDialog } from './sku-edit-dialog';

jest.mock('@/lib/api/domains/inventory/skus.client', () => ({
  skusClient: {
    getSku: jest.fn(),
    updateSku: jest.fn(),
    addBarcode: jest.fn(),
    removeBarcode: jest.fn(),
  },
}));
jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
}));

const read = jest.mocked(skusClient.getSku);
const update = jest.mocked(skusClient.updateSku);
const add = jest.mocked(skusClient.addBarcode);
const remove = jest.mocked(skusClient.removeBarcode);
const onClose = jest.fn();
const onDone = jest.fn();

const MAIN: BarcodeDto = { id: 'b-1', barcode: '8801234', isPrimary: true };
const EXTRA: BarcodeDto = { id: 'b-2', barcode: '8805678', isPrimary: false };
let barcodes: BarcodeDto[];
let client: QueryClient;

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) => userEvent.click(button(name));
const alertText = async () => (await screen.findByRole('alert')).textContent;
const refusal = (statusCode: number, message: string) =>
  new CustomError({ message, statusCode });
const unknown = () => refusal(500, UNKNOWN_RESULT_MESSAGE);

function mount() {
  return render(
    <QueryClientProvider client={client}>
      <SkuEditDialog
        sku={sku({ skuId: 'sku-1', skuName: '화이트' })}
        warehouse={{ id: 'w-1', name: '부천 물류창고' }}
        onClose={onClose}
        onDone={onDone}
      />
    </QueryClientProvider>
  );
}

async function open() {
  const view = mount();
  await waitFor(() => expect(button('저장').disabled).toBe(false));

  return view;
}

const rename = async (name: string) => {
  await userEvent.clear(field('옵션명'));
  if (name) await userEvent.type(field('옵션명'), name);
};

beforeEach(() => {
  jest.resetAllMocks();
  mockAllowed = true;
  client = new QueryClient();
  barcodes = [MAIN, EXTRA];
  read.mockImplementation(async () =>
    skuDetail({ id: 'sku-1', name: '화이트', barcodes: [...barcodes] })
  );
  update.mockResolvedValue(skuDetail());
  add.mockImplementation(async (_id, { barcode }) => {
    const row = { id: `new-${barcode}`, barcode, isPrimary: false };
    barcodes.push(row);

    return row;
  });
  remove.mockImplementation(async (_id, barcodeId) => {
    barcodes = barcodes.filter((row) => row.id !== barcodeId);
  });
});

afterEach(cleanup);

describe('이름', () => {
  it('바꾼 이름만 보내고 알린다', async () => {
    await open();
    await rename(' 새 이름 ');
    await press('저장');

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith('옵션 정보를 바꿨어요')
    );
    expect(update.mock.calls).toEqual([['sku-1', { name: '새 이름' }]]);
  });

  it('그대로면 부르지 않고 닫고, 비우면 저장이 꺼진다', async () => {
    await open();
    await rename(' ');
    expect(button('저장').disabled).toBe(true);

    await rename('화이트');
    await press('저장');

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
  });

  it('응답을 못 받으면 성공으로 알리지 않는다', async () => {
    update.mockRejectedValue(unknown());
    await open();
    await rename('새 이름');
    await press('저장');

    expect(await alertText()).toBe(
      '응답을 받지 못해 바뀌었는지 알 수 없어요. 창을 다시 열어 확인해 주세요'
    );
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('열기', () => {
  it('캐시가 있어도 다시 읽고 그 전에는 고칠 수 없다', async () => {
    client.setQueryData(['skus', 'sku-1'], skuDetail({ name: '옛 이름' }));
    let finish = () => {};
    read.mockReturnValueOnce(
      new Promise(
        (resolve) =>
          (finish = () =>
            resolve(skuDetail({ name: '화이트', barcodes: [MAIN, EXTRA] })))
      )
    );
    mount();

    expect(button('저장').disabled).toBe(true);
    await userEvent.type(field('바코드 추가'), '8809{Enter}');
    expect(add).not.toHaveBeenCalled();

    await act(async () => finish());
    await waitFor(() => expect(field('옵션명').value).toBe('화이트'));
    expect(read).toHaveBeenCalledTimes(1);
    expect(button('저장').disabled).toBe(false);
  });

  it('못 읽으면 알리고 다시 시도한다', async () => {
    read.mockRejectedValueOnce(refusal(500, '서버가 답하지 않아요'));
    mount();

    expect(await alertText()).toContain('서버가 답하지 않아요');
    expect(button('저장').disabled).toBe(true);

    await press('다시 시도');
    await waitFor(() => expect(button('저장').disabled).toBe(false));
  });

  it('권한이 없으면 저장·추가·삭제가 꺼진다', async () => {
    mockAllowed = false;
    mount();
    await screen.findByText('8805678');
    await userEvent.type(field('바코드 추가'), '8809{Enter}');

    expect(button('저장').disabled).toBe(true);
    expect(button('추가').disabled).toBe(true);
    expect(button('8805678 삭제').disabled).toBe(true);
    expect(add).not.toHaveBeenCalled();
  });
});

describe('바코드', () => {
  it('찍으면 추가하고 목록을 다시 읽는다', async () => {
    await open();
    await userEvent.keyboard('8800001{Enter}');

    expect(await screen.findByText('8800001')).toBeTruthy();
    expect(add.mock.calls).toEqual([['sku-1', { barcode: '8800001' }]]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(field('바코드 추가').value).toBe('');
    expect(update).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('이 옵션에 이미 있거나 너무 길면 부르지 않는다', async () => {
    await open();
    await userEvent.keyboard('8805678{Enter}');
    expect(await alertText()).toBe('8805678 바코드는 이 옵션에 이미 있어요');

    await userEvent.keyboard(`${'8'.repeat(65)}{Enter}`);
    expect(await alertText()).toBe('바코드는 64자까지 넣을 수 있어요');
    expect(add).not.toHaveBeenCalled();
  });

  it('다른 옵션이 쓰는 바코드면 알리고, 다음에 찍은 것과 섞이지 않는다', async () => {
    add.mockRejectedValueOnce(refusal(409, 'Barcode 8800001 already exists'));
    await open();
    await userEvent.keyboard('8800001{Enter}');

    expect(await alertText()).toBe('이미 등록된 바코드예요');
    await waitFor(() => expect(button('저장').disabled).toBe(false));

    await userEvent.keyboard('8800002{Enter}');
    await screen.findByText('8800002');
    expect(add.mock.calls.map(([, body]) => body.barcode)).toEqual([
      '8800001',
      '8800002',
    ]);
  });

  it('중복이 아닌 409 는 서버가 준 이유를 보인다', async () => {
    add.mockRejectedValueOnce(refusal(409, '다른 작업이 옵션을 바꾸고 있어요'));
    await open();
    await userEvent.keyboard('8800001{Enter}');

    expect(await alertText()).toBe('다른 작업이 옵션을 바꾸고 있어요');
  });

  it('응답을 못 받으면 목록을 다시 읽고 확인하라고 한다', async () => {
    add.mockImplementationOnce(async () => {
      barcodes.push({ id: 'b-3', barcode: '8800001', isPrimary: false });
      throw unknown();
    });
    await open();
    await userEvent.keyboard('8800001{Enter}');

    expect(await alertText()).toBe(
      '응답을 받지 못했어요. 8800001 바코드가 목록에 있는지 확인해 주세요'
    );
    expect(screen.getByText('8800001')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('대표 바코드는 삭제가 없고, 다른 바코드는 한 번 더 묻고 지운다', async () => {
    await open();
    expect(screen.getByText('대표')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '8801234 삭제' })).toBeNull();

    await press('8805678 삭제');
    expect(screen.getByText('8805678 바코드를 삭제할까요?')).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();

    await press('바코드 삭제');
    await waitFor(() => expect(screen.queryByText('8805678')).toBeNull());
    expect(remove.mock.calls).toEqual([['sku-1', 'b-2']]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('취소하면 지우지 않는다', async () => {
    await open();
    await press('8805678 삭제');
    await press('취소');

    expect(screen.queryByText('8805678 바코드를 삭제할까요?')).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'Barcode with ID b-2 not found', '이미 지워진 바코드예요'],
    [
      404,
      'SKU with ID sku-1 not found',
      '지워진 옵션이에요. 목록을 새로 불러와 주세요',
    ],
    [400, 'Cannot remove primary barcode', '대표 바코드는 지울 수 없어요'],
  ])(
    '서버가 %s %s 로 거절하면 우리말로 알린다',
    async (status, text, shown) => {
      remove.mockRejectedValue(refusal(status, text));
      await open();
      await press('8805678 삭제');
      await press('바코드 삭제');

      expect(await alertText()).toBe(shown);
    }
  );
});

describe('스캐너의 Enter', () => {
  it('이름 칸과 저장 버튼에서는 저장하지 않는다', async () => {
    await open();
    await rename('새 이름');
    await userEvent.keyboard('{Enter}');
    act(() => button('저장').focus());
    await userEvent.keyboard('{Enter}');

    expect(update).not.toHaveBeenCalled();
  });

  it('삭제 확인에서는 지우지도 추가하지도 않는다', async () => {
    await open();
    await press('8805678 삭제');
    await userEvent.keyboard('8800001{Enter}');

    expect(
      await screen.findByText(
        '위 물음에 먼저 답하고, 방금 찍은 바코드는 다시 찍어 주세요'
      )
    ).toBeTruthy();

    act(() => button('바코드 삭제').focus());
    await userEvent.keyboard('{Enter}');

    expect(remove).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(button('저장').disabled).toBe(true);
  });
});

it('보내는 동안 두 번 보내거나 닫을 수 없고, 창이 사라진 뒤 끝나면 창고와 옵션을 넣어 알린다', async () => {
  let finish = () => {};
  add.mockReturnValueOnce(
    new Promise(
      (resolve) =>
        (finish = () =>
          resolve({ id: 'b-3', barcode: '8800001', isPrimary: false }))
    )
  );
  const { unmount } = await open();
  await userEvent.keyboard('8800001{Enter}');
  await userEvent.keyboard('8800002{Enter}');

  expect(await alertText()).toBe(
    '앞 바코드를 처리하는 중이에요. 방금 찍은 바코드는 다시 찍어 주세요'
  );
  expect(button('닫기').disabled).toBe(true);
  await userEvent.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();
  expect(add).toHaveBeenCalledTimes(1);

  unmount();
  await act(async () => finish());

  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith(
      '부천 물류창고 화이트 옵션 수정: 8800001 바코드를 추가했어요'
    )
  );
});

it('창이 사라진 뒤 거절되면 창고와 옵션을 넣어 알린다', async () => {
  let fail = () => {};
  update.mockReturnValueOnce(
    new Promise(
      (_, reject) => (fail = () => reject(refusal(404, 'SKU not found')))
    )
  );
  const { unmount } = await open();
  await rename('새 이름');
  await press('저장');
  unmount();
  await act(async () => fail());

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      '부천 물류창고 화이트 옵션 수정: 지워진 옵션이에요. 목록을 새로 불러와 주세요'
    )
  );
  expect(onDone).not.toHaveBeenCalled();
});
