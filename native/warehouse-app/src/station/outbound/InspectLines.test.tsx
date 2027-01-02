import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { InspectionRow } from '../../domains/outbound/inspection';
import { CurrentItem } from './CurrentItem';
import { currentRowOf, InspectLines } from './InspectLines';

vi.mock('../../app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/config')>()),
  filePublicBaseUrl: 'https://file.tenant-2.example',
}));

const row = (patch: Partial<InspectionRow>): InspectionRow => ({
  shipmentLineId: 'l',
  name: '상품',
  imageFileIds: [],
  barcode: null,
  locations: [],
  ordered: 1,
  scanned: 0,
  done: false,
  ...patch,
});

const ROWS = [
  row({
    shipmentLineId: 'a',
    name: '컬러크림 6N',
    barcode: '8801001',
    locations: [{ code: 'A-03-2', qty: 1 }],
    imageFileIds: ['color-file'],
  }),
  row({
    shipmentLineId: 'b',
    name: '헤어롤',
    locations: [{ code: 'B-11-1', qty: 1 }],
  }),
  row({ shipmentLineId: 'c', name: '집게핀', scanned: 1, done: true }),
];

describe('이 상자에 담을 상품', () => {
  it('다 찍지 않은 첫 줄이 지금 줄, 다 찍은 줄은 다 찍음, 머리는 상자 전체 찍은 수 / 담을 수', () => {
    render(<InspectLines rows={ROWS} total={{ scanned: 1, ordered: 3 }} />);
    const list = screen.getByRole('list', { name: '이 상자에 담을 상품' });
    const [first, second, third] = within(list).getAllByRole('listitem');

    expect(first).toHaveAttribute('aria-current', 'true');
    expect(second).not.toHaveAttribute('aria-current');
    expect(third).toHaveTextContent('다 찍음');
    expect(first).toHaveTextContent('A-03-2');
    expect(first).toHaveTextContent('0 / 1');
    expect(first).toHaveTextContent('8801001');
    expect(screen.getByRole('status', { name: '진행' })).toHaveTextContent(
      '1 / 3'
    );
  });

  it('나뉜 줄은 위치마다 수량과 함께 보인다', () => {
    render(
      <InspectLines
        rows={[
          row({
            ordered: 3,
            locations: [
              { code: 'A-01-05', qty: 2 },
              { code: 'A-01-06', qty: 1 },
            ],
          }),
        ]}
        total={{ scanned: 0, ordered: 3 }}
      />
    );

    expect(screen.getByText('A-01-05 ×2')).toBeInTheDocument();
    expect(screen.getByText('A-01-06 ×1')).toBeInTheDocument();
  });
});

describe('지금 줄', () => {
  it('직전에 찍은 줄이 덜 찼으면 그 줄이 지금 줄이다 — 이 상품 전량 F8 의 대상과 같다', () => {
    expect(currentRowOf(ROWS, 'b')?.shipmentLineId).toBe('b');
    expect(currentRowOf(ROWS, 'c')?.shipmentLineId).toBe('a');
    expect(currentRowOf(ROWS, null)?.shipmentLineId).toBe('a');
  });
});

describe('지금 찍을 상품', () => {
  it('선반·이름·남은 수를 보이고, 사진이 없으면 회색 자리', () => {
    render(<CurrentItem row={{ ...ROWS[1], ordered: 3, scanned: 1 }} />);
    const region = screen.getByRole('region', { name: '지금 찍을 상품' });

    expect(region).toHaveTextContent('B-11-1');
    expect(region).toHaveTextContent('헤어롤');
    expect(region).toHaveTextContent('2개만 찍으면 돼요');
    expect(
      within(region).getByTestId('current-photo-empty')
    ).toBeInTheDocument();
  });

  it('사진을 못 불러오면 깨진 그림 대신 회색 자리', () => {
    render(<CurrentItem row={ROWS[0]} />);
    const image = document.querySelector('img');

    expect(image?.getAttribute('src')).toBe(
      'https://file.tenant-2.example/files/public/color-file'
    );
    fireEvent.error(image!);
    expect(screen.getByTestId('current-photo-empty')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('찍을 줄이 없으면 모두 찍었어요', () => {
    render(<CurrentItem row={null} />);

    expect(
      screen.getByRole('region', { name: '지금 찍을 상품' })
    ).toHaveTextContent('모두 찍었어요');
  });
});
