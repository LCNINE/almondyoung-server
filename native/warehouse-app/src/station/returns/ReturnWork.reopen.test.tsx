import 'fake-indexeddb/auto';
import { act, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createTestRuntime } from '../outbound/__fixtures__/outboundServer';
import {
  flash,
  press,
  renderStation,
  scan,
  stationPrefs,
} from '../outbound/__fixtures__/renderStation';
import { AWAITING } from './__fixtures__/renderReturns';
import {
  createReturnsServer,
  WAREHOUSE_ID,
} from './__fixtures__/returnsServer';
import { ReturnWork } from './ReturnWork';

it('거절 뒤 다시 여는 중 오류가 나면 잠근 채 다시 열어 달라고 안내한다', async () => {
  const server = createReturnsServer({ returns: [AWAITING] });
  const opened = server.view(AWAITING.id);
  const reopen = vi.fn(() => {
    throw new TypeError('malformed return');
  });
  const toList = vi.fn();

  renderStation(
    () => (
      <ReturnWork
        view={opened}
        firstScan="8801001"
        warehouseId={WAREHOUSE_ID}
        reopen={reopen}
        toList={toList}
        onActivity={() => {}}
      />
    ),
    {
      runtime: createTestRuntime(server),
      prefs: stationPrefs(),
      path: '/customer-returns',
    }
  );
  await screen.findByRole('region', { name: '반품 검수' });
  await act(async () => {});
  server.setStatus(AWAITING.id, 'cancelled');

  press('F11');

  expect(await screen.findByRole('alert')).toHaveTextContent(
    '다시 읽지 못했어요 — 이 반품을 다시 열어 확인하세요'
  );
  expect(reopen).toHaveBeenCalledTimes(1);
  expect(flash()).toBe('error');

  scan('8801001');
  await act(async () => {});

  expect(screen.getByRole('status', { name: '진행' })).toHaveTextContent(
    '1 / 2'
  );

  press('Escape');
  await screen.findByText('한 번 더 누르면 찍은 것을 버려요');
  press('Escape');

  await waitFor(() => expect(toList).toHaveBeenCalledTimes(1));
});
