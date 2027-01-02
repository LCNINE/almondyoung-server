/** @jest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { LabelImageBatch } from '@/lib/api/domains/inventory/labels.client';
import { AFTER_PRINT_HINTS } from '../lib/label-print-document';
import { printLabelImages } from '../lib/print-labels';
import { LabelActions, LabelResultView, useLabelResult } from './label-result';

jest.mock('../lib/print-labels', () => ({ printLabelImages: jest.fn() }));

const PNG = 'iVBORw0KGgo=';
const names: Record<string, string> = { 'sku-a': 'A 상품', 'sku-b': 'B 상품' };

function Harness({ make }: { make: () => Promise<LabelImageBatch> }) {
  const result = useLabelResult();
  return (
    <>
      <LabelResultView
        result={result}
        context="sku-30x10"
        nameOf={(ref, code) => names[ref] ?? code ?? ref}
      />
      <LabelActions
        result={result}
        onClose={() => {}}
        onPreview={() => void result.load(make)}
        previewDisabled={false}
        previewPending={false}
      />
    </>
  );
}

async function preview(make: () => Promise<LabelImageBatch>) {
  render(<Harness make={make} />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
  });
}

function isDisabled(name: string | RegExp): boolean {
  return (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('라벨 미리보기 결과와 인쇄 뒤 다음 길', () => {
  it('일부가 건너뛰면 찍을 장수만 인쇄하고 빠진 상품과 사유를 이름으로 보인다', async () => {
    await preview(async () => ({
      format: 'png',
      data: '',
      images: [{ widthMm: 30, heightMm: 10, copies: 3, png: PNG }],
      labels: 3,
      skipped: [
        { ref: 'sku-b', code: 'C-22', reason: 'NO_BARCODE' },
        { ref: 'sku-x', code: null, reason: 'NOT_FOUND' },
      ],
    }));

    expect(screen.getByText('B 상품: 등록된 바코드가 없어요')).toBeTruthy();
    expect(screen.getByText('sku-x: 찾을 수 없어요')).toBeTruthy();
    expect(isDisabled('3장 인쇄')).toBe(false);
  });

  it('전부 건너뛰면 찍을 라벨이 없다고 알리고 인쇄를 막는다', async () => {
    await preview(async () => ({
      format: 'png',
      data: '',
      images: [],
      labels: 0,
      skipped: [{ ref: 'sku-a', code: 'C-11', reason: 'BARCODE_TOO_WIDE' }],
    }));

    expect(screen.getByText('찍을 라벨이 없어요')).toBeTruthy();
    expect(
      screen.getByText(
        'A 상품: 바코드가 길어 1×3 에 안 들어가요. 3×5 를 쓰세요'
      )
    ).toBeTruthy();
    expect(isDisabled('0장 인쇄')).toBe(true);
  });

  it('인쇄 창을 열면 출력 확인을 맡기고 용지·재인쇄·물류앱 길을 함께 보인다', async () => {
    jest.mocked(printLabelImages).mockResolvedValue();
    const images = [{ widthMm: 30, heightMm: 10, copies: 2, png: PNG }];
    await preview(async () => ({
      format: 'png',
      data: '',
      images,
      labels: 2,
      skipped: [],
    }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '2장 인쇄' }));
    });

    expect(printLabelImages).toHaveBeenCalledWith(images);
    const status = screen.getByRole('status');
    expect(status.textContent).toContain(
      '라벨 2장의 인쇄 창을 열었어요. 프린터에서 나왔는지 확인해 주세요.'
    );
    for (const hint of AFTER_PRINT_HINTS)
      expect(status.textContent).toContain(hint);
    expect(status.textContent).toContain('물류앱');
  });

  it('인쇄 창을 못 열면 그 이유를 알리고 다시 인쇄할 수 있게 둔다', async () => {
    jest
      .mocked(printLabelImages)
      .mockRejectedValue(
        new Error(
          '라벨 그림을 열지 못했어요. 미리보기를 다시 만든 뒤 인쇄해 주세요.'
        )
      );
    await preview(async () => ({
      format: 'png',
      data: '',
      images: [{ widthMm: 30, heightMm: 10, copies: 1, png: PNG }],
      labels: 1,
      skipped: [],
    }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '1장 인쇄' }));
    });

    expect(screen.getByRole('alert').textContent).toBe(
      '라벨 그림을 열지 못했어요. 미리보기를 다시 만든 뒤 인쇄해 주세요.'
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(isDisabled('1장 인쇄')).toBe(false);
  });

  it('미리보기를 못 만들면 core 문구를 그대로 알리고 인쇄를 막는다', async () => {
    await preview(async () => {
      throw new Error('한 번에 500장까지 찍을 수 있습니다. (요청 501장)');
    });

    expect(screen.getByRole('alert').textContent).toBe(
      '한 번에 500장까지 찍을 수 있습니다. (요청 501장)'
    );
    expect(isDisabled('인쇄')).toBe(true);
    expect(printLabelImages).not.toHaveBeenCalled();
  });
});
