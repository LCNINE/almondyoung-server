/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExcludeShipmentDialog } from './exclude-shipment-dialog';

it('배치 서랍 기본값은 송장 그대로 두기이고 고른 값을 확인 동작에 전달한다', async () => {
  const confirm = jest.fn();
  const user = userEvent.setup();

  render(
    <ExcludeShipmentDialog
      trackingNo="12345678"
      box={{
        orderLabel: '#6141',
        itemSummary: '펌제 외 4건',
        totalQty: 7,
        stageLabel: '피킹 중',
        started: true,
      }}
      defaultVoidWaybill={false}
      onClose={() => undefined}
      onConfirm={confirm}
    />
  );

  expect(screen.getByText('#6141 · 펌제 외 4건')).toBeTruthy();
  expect(screen.getByText('7개 · 피킹 중')).toBeTruthy();
  expect(screen.getByText(/되돌림 바구니에 넣어야 빼기가 끝나요/)).toBeTruthy();
  expect(screen.getByText('12345678')).toBeTruthy();
  expect(
    screen.getByRole('radio', { name: '그대로 두기' }).getAttribute('data-state')
  ).toBe('checked');
  await user.click(screen.getByRole('radio', { name: '버리기' }));
  await user.click(screen.getByRole('button', { name: '빼기' }));

  expect(confirm).toHaveBeenCalledWith(true);
});

it('피킹 전 상자면 꺼낸 상품 안내를 하지 않는다', () => {
  render(
    <ExcludeShipmentDialog
      box={{ orderLabel: '#1', itemSummary: '상품', stageLabel: '대기', started: false }}
      defaultVoidWaybill={false}
      onClose={() => undefined}
      onConfirm={() => undefined}
    />
  );

  expect(screen.queryByText(/되돌림 바구니/)).toBeNull();
});

it('확인을 취소하면 제외 요청을 보내지 않는다', async () => {
  const confirm = jest.fn();
  const close = jest.fn();
  const user = userEvent.setup();

  render(
    <ExcludeShipmentDialog
      defaultVoidWaybill={false}
      onClose={close}
      onConfirm={confirm}
    />
  );
  await user.click(screen.getByRole('button', { name: '취소' }));

  expect(confirm).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});
