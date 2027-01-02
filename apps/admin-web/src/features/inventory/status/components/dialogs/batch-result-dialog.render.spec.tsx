/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BatchResultDialog } from './batch-result-dialog';

it('끝낸 수와 실패·건너뛴 항목의 이름과 이유를 보인다', async () => {
  const onClose = jest.fn();
  render(
    <BatchResultDialog
      title="재고연동"
      doneText="1개 완료"
      result={{
        done: 1,
        failed: [{ name: '화이트', reason: '지워진 옵션이에요' }],
        skipped: [{ name: '블랙', reason: '직배송이에요' }],
      }}
      onClose={onClose}
    />
  );

  expect(screen.getByRole('dialog', { name: '재고연동' })).toBeTruthy();
  expect(screen.getByText('1개 완료')).toBeTruthy();
  expect(screen.getByText('1개는 끝내지 못했어요')).toBeTruthy();
  expect(screen.getByText('화이트 · 지워진 옵션이에요')).toBeTruthy();
  expect(screen.getByText('1개는 건너뛰었어요')).toBeTruthy();
  expect(screen.getByText('블랙 · 직배송이에요')).toBeTruthy();

  await userEvent.click(screen.getByRole('button', { name: '닫기' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('단위를 넘기면 그 단위로 센다', () => {
  render(
    <BatchResultDialog
      title="선택 취소"
      doneText="0건 완료"
      unit="건"
      result={{
        done: 0,
        failed: [{ name: '화이트', reason: '이미 취소된 기록이에요' }],
        skipped: [],
      }}
      onClose={() => undefined}
    />
  );

  expect(screen.getByText('1건은 끝내지 못했어요')).toBeTruthy();
});
