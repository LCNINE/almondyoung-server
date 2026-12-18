import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { page, renderStock } from './__fixtures__/renderStock';

const reply = () => page([]);

describe('2-⑤ 입출고 목록', () => {
  it('표 머리와 안내를 보이고 아직 없는 기능은 꺼져 있다', async () => {
    renderStock(reply, { at: '/stock/log' });

    const table = await screen.findByRole('table', { name: '입출고 목록' });
    for (const col of [
      '일자',
      '구분',
      '상품명',
      '옵션명',
      '창고명',
      '입력구분',
      '작업구분',
      '수량',
      '작업자',
      '메모',
    ])
      expect(
        within(table).getByRole('columnheader', { name: col })
      ).toBeInTheDocument();
    expect(
      screen.getByText(/창고 전체 입출고 목록은 아직 볼 수 없어요/)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '검색' })).toBeDisabled();
    expect(screen.getByLabelText('기간 시작')).toBeDisabled();
    expect(screen.getByRole('button', { name: '선택 취소' })).toBeDisabled();
  });

  it('재고 현황 목록으로 돌아간다', async () => {
    const { router } = renderStock(reply, { at: '/stock/log' });

    fireEvent.click(
      await screen.findByRole('button', { name: '재고 현황 목록' })
    );

    await waitFor(() => expect(router.state.location.pathname).toBe('/stock'));
  });
});
