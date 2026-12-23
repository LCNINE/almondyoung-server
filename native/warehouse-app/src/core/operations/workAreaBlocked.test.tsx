import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { StoredOperation } from './operationStore';
import { AreaContext, useOtherWorkName } from './workArea';
import { useWorkAreaBlocked } from './WorkBoundary';

const op = (path: string): StoredOperation => ({
  id: path,
  scope: 'worker',
  resource: path,
  method: 'POST',
  path,
  bodyJson: '{}',
  createdAt: Date.now(),
  status: 'uncertain',
  attempts: 4,
});

const watch = (paths: string[]) =>
  renderHook(
    () => ({
      move: useWorkAreaBlocked('movement'),
      box: useWorkAreaBlocked('outbound', {
        path: '/shipments/s-1/simple-outbound-scans',
      }),
      inbound: useWorkAreaBlocked('inbound'),
      name: useOtherWorkName(),
    }),
    {
      wrapper: ({ children }) => (
        <AreaContext.Provider
          value={{
            operations: paths.map(op),
            scope: 'worker',
            problem: false,
            restoring: false,
            recheck: async () => {},
          }}
        >
          {children}
        </AreaContext.Provider>
      ),
    }
  ).result.current;

it('결과를 모르는 선반 변경은 이동과 출고 박스 스캔을 막지 않는다', () => {
  expect(watch(['/movement/usual-shelf'])).toEqual({
    move: false,
    box: false,
    inbound: false,
    name: null,
  });
});

it('결과를 모르는 묶음 적치는 입고만 막고 출고 박스 스캔은 막지 않는다', () => {
  expect(watch(['/inbound/putaway/batch'])).toEqual({
    move: false,
    box: false,
    inbound: true,
    name: null,
  });
});

it('다른 남은 작업은 그대로 막고, 막은 작업의 이름만 알린다', () => {
  expect(watch(['/movement/usual-shelf', '/movement/move'])).toEqual({
    move: true,
    box: true,
    inbound: false,
    name: '적치·이동',
  });
  expect(watch(['/movement/usual-shelf', '/inbound/simple'])).toEqual({
    move: false,
    box: true,
    inbound: true,
    name: '입고',
  });
});
