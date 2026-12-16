import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WarehouseProvider, useWarehouse } from '../../app/warehouse-context';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import type { WorkCounts } from '../work/workCounts';
import { remainingText, WarehouseChoices } from './WarehouseChoices';

const EMPTY: WorkCounts = {
  outbound: null,
  inbound: null,
  putaway: null,
  returns: null,
  attention: null,
  putawayMore: false,
  returnsMore: false,
};

const COUNTS: Record<string, WorkCounts> = {
  w1: {
    ...EMPTY,
    outbound: 9,
    inbound: 4,
    putaway: 50,
    returns: 5,
    putawayMore: true,
  },
  w2: { ...EMPTY, outbound: 0, inbound: 2, putaway: 0, returns: 0 },
  w3: { ...EMPTY, outbound: 9 },
};

vi.mock('../work/useWorkCounts', () => ({
  useWorkCounts: (id: string, options: { attention?: boolean }) => {
    if (options.attention !== false)
      throw new Error('먼저 볼 것은 부르지 않는다');

    return COUNTS[id];
  },
}));

vi.mock('../../domains/warehouse/useWarehouses', () => ({
  useWarehouses: () => ({
    data: [
      { id: 'w1', name: '부천 물류창고', location: null },
      { id: 'w2', name: '중국 물류창고', location: null },
    ],
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

function Current() {
  const { warehouseName } = useWarehouse();

  return <span data-testid="current">{warehouseName ?? '없음'}</span>;
}

function renderChoices(seed: Record<string, string> = {}, onPicked = vi.fn()) {
  render(
    <WarehouseProvider prefs={createMemoryPrefs(seed)}>
      <WarehouseChoices onPicked={onPicked} />
      <Current />
    </WarehouseProvider>
  );

  return onPicked;
}

describe('remainingText', () => {
  it('0 인 일은 빼고, 다 0 이면 남은 일 없음, 모르는 게 있으면 불러오는 중', () => {
    expect(remainingText(COUNTS.w1)).toBe(
      '출고 9 · 입고 4 · 적치 50+ · 반품 5'
    );
    expect(remainingText(COUNTS.w2)).toBe('입고 2');
    expect(
      remainingText({
        ...EMPTY,
        outbound: 0,
        inbound: 0,
        putaway: 0,
        returns: 0,
      })
    ).toBe('남은 일 없음');
    expect(remainingText({ ...EMPTY, outbound: 0 })).toBe('불러오는 중…');
    expect(remainingText(COUNTS.w3)).toBe('불러오는 중…');
  });
});

describe('WarehouseChoices', () => {
  it('창고마다 남은 일을 보이고 지난번 창고를 표시한다', () => {
    renderChoices({
      'almondwms.warehouse': JSON.stringify({
        id: 'w1',
        name: '부천 물류창고',
      }),
    });

    const last = screen.getByRole('button', { name: /부천 물류창고/ });
    expect(last).toHaveTextContent(
      '지난번에 쓴 창고 · 출고 9 · 입고 4 · 적치 50+ · 반품 5'
    );
    expect(last).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: /중국 물류창고/ })
    ).toHaveTextContent('입고 2');
  });

  it('누르면 그 창고를 고르고 알린다', async () => {
    const onPicked = renderChoices();

    await userEvent.click(
      screen.getByRole('button', { name: /중국 물류창고/ })
    );

    expect(screen.getByTestId('current')).toHaveTextContent('중국 물류창고');
    expect(onPicked).toHaveBeenCalledOnce();
  });
});
