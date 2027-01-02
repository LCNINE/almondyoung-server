import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ConflictError } from '../core/data/httpClient';
import {
  group,
  page,
  renderStock,
  sku,
  type Call,
} from './__fixtures__/renderStock';

const one = group({ skus: [sku({ skuId: 's-1', skuName: '화이트' })] });

const detail = (
  barcodes = [
    { id: 'b-1', barcode: '8801234', isPrimary: true },
    { id: 'b-2', barcode: '8805678', isPrimary: false },
  ]
) => ({
  id: 's-1',
  code: 'C-1',
  name: '화이트',
  safetyStock: 0,
  barcodes,
});

function reply(
  opts: {
    holdDetail?: Promise<unknown>;
    holdWrite?: Promise<unknown>;
    duplicate?: boolean;
    failDetail?: () => boolean;
  } = {}
) {
  return (call: Call) => {
    if (call.path.startsWith('/inventory/stocks/summary/by-group')) {
      return page([one]);
    }

    if (call.path === '/inventory/skus/s-1' && !call.method) {
      if (opts.failDetail?.()) {
        throw new Error('down');
      }

      return opts.holdDetail ? opts.holdDetail.then(() => detail()) : detail();
    }

    if (call.path.startsWith('/inventory/stocks/history?')) {
      return [];
    }

    if (call.path.endsWith('/unshipped-orders')) {
      return { items: [] };
    }

    if (call.path.startsWith('/inventory/stocks/sku/')) {
      return { summary: null, details: [] };
    }

    if (call.method === 'POST' && opts.duplicate) {
      throw new ConflictError('Barcode 8800000000001 already exists');
    }

    if (call.method && opts.holdWrite) {
      return opts.holdWrite.then(() => ({}));
    }

    return {};
  };
}

const detailReads = (calls: Call[]) =>
  calls.filter((c) => c.path === '/inventory/skus/s-1' && !c.method);

async function openEdit(r = reply()) {
  const view = renderStock(r);
  await screen.findByText('화이트');
  fireEvent.click(screen.getByRole('button', { name: '수정' }));
  const box = await screen.findByRole('dialog', { name: '옵션 수정' });

  await waitFor(() =>
    expect(within(box).getByLabelText('옵션명')).toHaveValue('화이트')
  );

  return { ...view, box };
}

describe('옵션 수정 창', () => {
  it('이름을 바꿔 저장하면 이름만 보내고 목록을 다시 읽는다', async () => {
    const { calls, box } = await openEdit();
    const before = calls.filter((c) =>
      c.path.startsWith('/inventory/stocks/summary/by-group')
    ).length;

    fireEvent.change(within(box).getByLabelText('옵션명'), {
      target: { value: '새 이름' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '저장' }));

    expect(await screen.findByText('옵션 정보를 바꿨어요')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '옵션 수정' })).toBeNull();

    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toEqual([
      expect.objectContaining({
        path: '/inventory/skus/s-1',
        body: { name: '새 이름' },
      }),
    ]);
    await waitFor(() =>
      expect(
        calls.filter((c) =>
          c.path.startsWith('/inventory/stocks/summary/by-group')
        ).length
      ).toBeGreaterThan(before)
    );
  });

  it('이름을 안 바꾸고 저장하면 요청 없이 닫힌다', async () => {
    const { calls, box } = await openEdit();

    fireEvent.click(within(box).getByRole('button', { name: '저장' }));

    expect(screen.queryByRole('dialog', { name: '옵션 수정' })).toBeNull();
    expect(calls.filter((c) => c.method)).toHaveLength(0);
  });

  it('이름을 비우면 저장이 꺼진다', async () => {
    const { box } = await openEdit();

    fireEvent.change(within(box).getByLabelText('옵션명'), {
      target: { value: '  ' },
    });

    expect(within(box).getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('바코드를 추가하면 바로 보내고 상세를 다시 읽는다', async () => {
    const { calls, box } = await openEdit();
    const reads = detailReads(calls).length;

    fireEvent.change(within(box).getByLabelText('바코드 추가'), {
      target: { value: '8800000000001' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '추가' }));

    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST')).toEqual([
        expect.objectContaining({
          path: '/inventory/skus/s-1/barcodes',
          body: { barcode: '8800000000001' },
        }),
      ])
    );
    await waitFor(() =>
      expect(detailReads(calls).length).toBeGreaterThan(reads)
    );
    expect(within(box).getByLabelText('바코드 추가')).toHaveValue('');
  });

  it('대표 바코드에는 삭제가 없고 다른 줄의 삭제는 그 바코드 id 로 지운다', async () => {
    const { calls, box } = await openEdit();

    expect(within(box).getByText('대표')).toBeInTheDocument();
    expect(
      within(box).queryByRole('button', { name: '8801234 삭제' })
    ).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: '8805678 삭제' }));

    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'DELETE')).toEqual([
        expect.objectContaining({ path: '/inventory/skus/s-1/barcodes/b-2' }),
      ])
    );
  });

  it('이미 있는 바코드면 한글로 알려 준다', async () => {
    const { box } = await openEdit(reply({ duplicate: true }));

    fireEvent.change(within(box).getByLabelText('바코드 추가'), {
      target: { value: '8800000000001' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '추가' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '이미 등록된 바코드예요'
    );
  });

  it('최신 상세를 받기 전에는 저장·추가·삭제를 끈다', async () => {
    let release: () => void = () => {};
    const holdDetail = new Promise<void>((resolve) => {
      release = resolve;
    });

    renderStock(reply({ holdDetail }));
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '수정' }));
    const box = await screen.findByRole('dialog', { name: '옵션 수정' });

    fireEvent.change(within(box).getByLabelText('바코드 추가'), {
      target: { value: '8800000000001' },
    });

    expect(within(box).getByRole('button', { name: '저장' })).toBeDisabled();
    expect(within(box).getByRole('button', { name: '추가' })).toBeDisabled();

    release();

    expect(
      await within(box).findByRole('button', { name: '8805678 삭제' })
    ).toBeEnabled();
  });

  it('요청이 도는 동안에는 닫기와 Esc 가 먹지 않고 두 번 보내지 않는다', async () => {
    let release: () => void = () => {};
    const holdWrite = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls, box } = await openEdit(reply({ holdWrite }));

    fireEvent.change(within(box).getByLabelText('바코드 추가'), {
      target: { value: '8800000000001' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '추가' }));
    fireEvent.click(within(box).getByRole('button', { name: '추가' }));

    expect(within(box).getByRole('button', { name: '닫기' })).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.getByRole('dialog', { name: '옵션 수정' })
    ).toBeInTheDocument();

    release();

    await waitFor(() =>
      expect(within(box).getByRole('button', { name: '닫기' })).toBeEnabled()
    );
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('옵션 내역 창의 옵션 수정도 같은 창을 연다', async () => {
    renderStock(reply());
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '내역' }));
    const history = await screen.findByRole('dialog', { name: '옵션 내역' });

    fireEvent.click(within(history).getByRole('button', { name: '옵션 수정' }));

    const box = await screen.findByRole('dialog', { name: '옵션 수정' });
    await waitFor(() =>
      expect(within(box).getByLabelText('옵션명')).toHaveValue('화이트')
    );
  });

  it('캐시가 있어도 다시 읽기가 실패하면 버튼을 끄고 요청을 보내지 않는다', async () => {
    let fail = false;
    const { calls } = renderStock(reply({ failDetail: () => fail }));
    await screen.findByText('화이트');
    fireEvent.click(screen.getByRole('button', { name: '내역' }));
    const history = await screen.findByRole('dialog', { name: '옵션 내역' });
    await within(history).findByText('8801234');

    fail = true;
    fireEvent.click(within(history).getByRole('button', { name: '옵션 수정' }));
    const box = await screen.findByRole('dialog', { name: '옵션 수정' });

    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    fireEvent.change(within(box).getByLabelText('옵션명'), {
      target: { value: '새 이름' },
    });
    fireEvent.change(within(box).getByLabelText('바코드 추가'), {
      target: { value: '8800000000001' },
    });

    expect(within(box).getByRole('button', { name: '저장' })).toBeDisabled();
    expect(within(box).getByRole('button', { name: '추가' })).toBeDisabled();
    expect(
      within(box).getByRole('button', { name: '8805678 삭제' })
    ).toBeDisabled();

    fireEvent.click(within(box).getByRole('button', { name: '저장' }));
    fireEvent.click(within(box).getByRole('button', { name: '8805678 삭제' }));

    expect(calls.filter((c) => c.method)).toHaveLength(0);
  });

  it('추가 뒤 다시 읽기가 실패하면 버튼이 꺼진 채로 남는다', async () => {
    let fail = false;
    const { box } = await openEdit(reply({ failDetail: () => fail }));

    fail = true;
    fireEvent.change(within(box).getByLabelText('바코드 추가'), {
      target: { value: '8800000000001' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '추가' }));

    expect(await within(box).findByRole('alert')).toBeInTheDocument();
    fireEvent.change(within(box).getByLabelText('바코드 추가'), {
      target: { value: '8800000000002' },
    });

    expect(within(box).getByRole('button', { name: '저장' })).toBeDisabled();
    expect(within(box).getByRole('button', { name: '추가' })).toBeDisabled();
    expect(
      within(box).getByRole('button', { name: '8805678 삭제' })
    ).toBeDisabled();
  });

  it('캐시가 있어도 네트워크가 끊겨 한 번도 못 읽었으면 버튼을 끄고 요청을 보내지 않는다', async () => {
    const { calls, queryClient } = renderStock(reply());
    await screen.findByText('화이트');
    queryClient.setQueryData(['sku-detail', 's-1'], detail());
    onlineManager.setOnline(false);

    try {
      fireEvent.click(screen.getByRole('button', { name: '수정' }));
      const box = await screen.findByRole('dialog', { name: '옵션 수정' });

      fireEvent.change(within(box).getByLabelText('옵션명'), {
        target: { value: '새 이름' },
      });
      fireEvent.change(within(box).getByLabelText('바코드 추가'), {
        target: { value: '8800000000001' },
      });

      expect(within(box).getByRole('button', { name: '저장' })).toBeDisabled();
      expect(within(box).getByRole('button', { name: '추가' })).toBeDisabled();
      expect(
        within(box).getByRole('button', { name: '8805678 삭제' })
      ).toBeDisabled();

      fireEvent.click(within(box).getByRole('button', { name: '저장' }));

      expect(detailReads(calls)).toHaveLength(0);
      expect(calls.filter((c) => c.method)).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
