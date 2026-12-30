/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import type { BoardStageKey } from '@/lib/api/domains/orders/order-progress.shape';
import { GroupBand, type BandCell } from './group-band';

const cell = (
  key: BoardStageKey,
  open: number | null,
  stuck = 0,
  hiddenReason?: string | null
): BandCell => ({ key, open, stuck, gaveUp: 0, oldestAt: null, hiddenReason });

const cells: BandCell[] = [
  cell('collect', 1),
  cell('accept', 2, 1),
  cell('fo', 3),
  cell('reserve', 4),
  cell('plan', 0),
  cell('waybill', 5, 2),
  cell('pick', 0),
  cell('dispatch', 0),
  cell('track', 0),
  cell('cancel_request', 0),
  cell('cancel', 0),
  cell('return_exchange', 0),
];

describe('묶음 카드', () => {
  it('카드 네 장에 합과 갇힘 합을 보인다', () => {
    render(
      <GroupBand
        cells={cells}
        selectedStage="accept"
        onSelectStage={() => {}}
      />
    );

    const total = (key: string) =>
      screen.getByTestId(`total-${key}`).textContent;
    expect(total('order')).toBe('6');
    expect(total('stock')).toBe('4');
    expect(total('ship')).toBe('5');
    expect(total('cs')).toBe('0');
    const order = screen.getByRole('button', { name: /^주문 정리/ });
    expect(order.textContent).toContain('갇힘 1');
    expect(
      screen.getByRole('button', { name: /^재고 기다림/ }).textContent
    ).toContain('갇힘 없음');
    expect(
      screen.getByRole('button', { name: /^출고 중/ }).textContent
    ).toContain('갇힘 2');
    expect(screen.getByRole('button', { name: /^CS/ }).textContent).toContain(
      '갇힘 없음'
    );
  });

  it('수를 읽지 못한 카드는 갇힘이 없다고 적지 않는다', () => {
    render(
      <GroupBand
        cells={cells.map((c) => ({ ...c, open: null, stuck: 0 }))}
        selectedStage="accept"
        onSelectStage={() => {}}
      />
    );

    expect(screen.queryByText('갇힘 없음')).toBeNull();
    expect(screen.getAllByText('갇힘 확인 전')).toHaveLength(4);
  });

  it('카드를 누르면 그 묶음의 기본 단계로 간다', () => {
    const onSelectStage = jest.fn();
    render(
      <GroupBand
        cells={cells}
        selectedStage="accept"
        onSelectStage={onSelectStage}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^출고 중/ }));

    expect(onSelectStage).toHaveBeenCalledWith('waybill');
  });

  it('단계 버튼을 누르면 그 단계로 간다', () => {
    const onSelectStage = jest.fn();
    render(
      <GroupBand
        cells={cells}
        selectedStage="accept"
        onSelectStage={onSelectStage}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '접수 2' }));

    expect(onSelectStage).toHaveBeenCalledWith('accept');
  });

  it('단계가 하나뿐인 묶음은 버튼 줄이 없다', () => {
    render(
      <GroupBand
        cells={cells}
        selectedStage="reserve"
        onSelectStage={() => {}}
      />
    );

    expect(screen.queryByRole('button', { name: '예약 4' })).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(4);
  });

  it('고른 카드만 aria-pressed 다', () => {
    render(
      <GroupBand
        cells={cells}
        selectedStage="waybill"
        onSelectStage={() => {}}
      />
    );

    expect(
      screen
        .getByRole('button', { name: /^출고 중/ })
        .getAttribute('aria-pressed')
    ).toBe('true');
    expect(
      screen.getByRole('button', { name: /^CS/ }).getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('숫자를 모르면 대시를 보이고 가린 단계는 이름만 보인다', () => {
    render(
      <GroupBand
        cells={[cell('collect', null, 0, '권한 없음'), cell('accept', null)]}
        selectedStage="collect"
        onSelectStage={() => {}}
      />
    );

    expect(
      screen.getByRole('button', { name: /^주문 정리/ }).textContent
    ).toContain('—');
    expect(screen.getByRole('button', { name: '수집' })).toBeTruthy();
  });

  it('모르는 건수는 카드와 단계 버튼 모두 대시다', () => {
    render(
      <GroupBand
        cells={[cell('accept', null), cell('fo', null)]}
        selectedStage="accept"
        onSelectStage={() => {}}
      />
    );

    expect(screen.getByTestId('total-order').textContent).toBe('—');
    expect(screen.getByRole('button', { name: '접수 —' })).toBeTruthy();
  });

  it('CS 단계 칸이 없으면 카드와 단계 버튼 모두 대시다', () => {
    render(
      <GroupBand
        cells={[]}
        selectedStage="cancel_request"
        onSelectStage={() => {}}
      />
    );

    expect(screen.getByTestId('total-cs').textContent).toBe('—');
    expect(screen.getByRole('button', { name: '취소 요청 —' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '반품·교환 —' })).toBeTruthy();
  });

  it('갇힘과 자동 멈춤을 한 줄로 보인다', () => {
    render(
      <GroupBand
        cells={[{ ...cell('plan', 1, 2), gaveUp: 1 }, cell('waybill', 0)]}
        selectedStage="plan"
        onSelectStage={() => {}}
      />
    );

    expect(
      screen.getByRole('button', { name: /^출고 중/ }).textContent
    ).toContain('갇힘 2 · 자동 멈춤 1');
  });
});
