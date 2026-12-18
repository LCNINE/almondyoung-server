import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BARCODE_LABEL_PRINTER_KEY } from '../core/hardware/print/labelPrinter';
import { SKU_LABEL_SIZE_KEY } from '../domains/labels/usePrintLabels';
import {
  group,
  page,
  renderStock,
  sku,
  stationPrefs,
  type Call,
} from './__fixtures__/renderStock';

const reply = (call: Call) => {
  if (call.path.startsWith('/inventory/stocks/summary/by-group'))
    return page([
      group({
        skus: [sku(), sku({ skuId: 'sku-2', skuName: '블랙', skuCode: 'C-2' })],
      }),
    ]);
  if (call.path === '/inventory/labels/skus')
    return { data: '^XA^XZ', labels: 3, skipped: [] };

  return {};
};

async function openPrint(printer = true) {
  const prefs = stationPrefs();
  if (printer) prefs.set(BARCODE_LABEL_PRINTER_KEY, 'usb:zebra');
  const print = vi.fn(async () => {});
  const view = renderStock(reply, { prefs, print });
  await screen.findByText('화이트');
  fireEvent.click(
    screen.getByRole('checkbox', { name: '프로 엣지 반영구 디자인 펜슬 선택' })
  );
  fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);
  fireEvent.click(
    screen.getByRole('menuitem', { name: '선택항목옵션 바코드인쇄' })
  );

  return {
    ...view,
    print,
    box: await screen.findByRole('dialog', { name: '바코드 인쇄' }),
  };
}

describe('2-⑥ 바코드 인쇄 창', () => {
  it('고른 옵션마다 장수를 정해 인쇄한다', async () => {
    const { calls, print, box } = await openPrint();

    fireEvent.change(within(box).getByLabelText('화이트 인쇄수량'), {
      target: { value: '2' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '인쇄하기' }));

    expect(
      await screen.findByText('바코드 3장을 인쇄했어요')
    ).toBeInTheDocument();
    expect(
      calls.find((c) => c.path === '/inventory/labels/skus')?.body
    ).toEqual({
      size: '50x30',
      items: [
        { skuId: 'sku-1', copies: 2 },
        { skuId: 'sku-2', copies: 1 },
      ],
    });
    expect(print).toHaveBeenCalledWith('usb:zebra', '^XA^XZ');
    expect(screen.queryByRole('dialog', { name: '바코드 인쇄' })).toBeNull();
  });

  it('전체적용은 모든 옵션 장수를 같게 맞춘다', async () => {
    const { box } = await openPrint();

    fireEvent.change(within(box).getByLabelText('전체 인쇄수량'), {
      target: { value: '4' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '전체적용' }));

    expect(within(box).getByLabelText('화이트 인쇄수량')).toHaveValue('4');
    expect(within(box).getByLabelText('블랙 인쇄수량')).toHaveValue('4');
  });

  it('라벨 프린터가 없으면 서버를 부르지 않고 알려 준다', async () => {
    const { calls, box } = await openPrint(false);

    fireEvent.click(within(box).getByRole('button', { name: '인쇄하기' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '라벨 프린터'
    );
    expect(calls.some((c) => c.path === '/inventory/labels/skus')).toBe(false);
  });

  it('지원하지 않는 칸은 꺼져 있다', async () => {
    const { box } = await openPrint();

    for (const label of ['양식', '시작위치', '창고'])
      expect(within(box).getByLabelText(label)).toBeDisabled();
  });

  it('인쇄 환경설정에서 고른 라벨 크기로 인쇄한다', async () => {
    const { calls, box } = await openPrint();

    fireEvent.click(within(box).getByRole('button', { name: '인쇄 환경설정' }));
    const setting = screen.getByRole('dialog', { name: '바코드인쇄 환경설정' });
    fireEvent.click(within(setting).getByRole('button', { name: '1×3' }));
    fireEvent.click(within(setting).getByRole('button', { name: '닫기' }));

    expect(
      screen.queryByRole('dialog', { name: '바코드인쇄 환경설정' })
    ).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: '인쇄하기' }));

    await screen.findByText('바코드 3장을 인쇄했어요');
    expect(
      calls.find((c) => c.path === '/inventory/labels/skus')?.body
    ).toMatchObject({ size: '30x10' });
  });

  it('바코드 인쇄 메뉴의 환경설정은 고르지 않아도 열린다', async () => {
    const prefs = stationPrefs();
    renderStock(reply, { prefs });
    await screen.findByText('화이트');

    fireEvent.click(screen.getAllByRole('button', { name: '바코드 인쇄' })[0]);
    fireEvent.click(
      screen.getByRole('menuitem', { name: '바코드인쇄 환경설정' })
    );

    const setting = screen.getByRole('dialog', { name: '바코드인쇄 환경설정' });
    fireEvent.click(within(setting).getByRole('button', { name: '1×3' }));
    expect(prefs.get(SKU_LABEL_SIZE_KEY)).toBe('30x10');
  });

  it('인쇄수량칸에 바코드가 찍히면 인쇄하지 않는다', async () => {
    const { calls, box } = await openPrint();

    fireEvent.change(within(box).getByLabelText('화이트 인쇄수량'), {
      target: { value: '8801234567890' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '인쇄하기' }));

    expect(await within(box).findByRole('alert')).toHaveTextContent(
      '수량칸에 바코드가 찍혔어요'
    );
    expect(calls.some((c) => c.path === '/inventory/labels/skus')).toBe(false);
  });
});
