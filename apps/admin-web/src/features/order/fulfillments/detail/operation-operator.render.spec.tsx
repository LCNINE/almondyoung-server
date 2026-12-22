/**
 * @jest-environment jsdom
 */
import { renderHook } from '@testing-library/react';
import { useCan } from '@/hooks/use-permission';
import { useOperatorNames } from './operation-operator';

jest.mock('@/hooks/use-permission', () => ({ useCan: jest.fn() }));
const mockUsers = {
  data: { data: [{ id: 'u-1', username: '박직원', loginId: 'park' }] },
};

jest.mock('@/lib/services/users/queries', () => ({
  useAdminUsersByIds: () => mockUsers,
}));

const can = jest.mocked(useCan);

it('이름을 볼 권한이 있으면 이름을 준다', () => {
  can.mockReturnValue({ status: 'ready', allowed: true });

  const { result } = renderHook(() => useOperatorNames(['u-1']));

  expect(result.current('u-1')).toBe('박직원');
});

it('권한이 회수되면 받아 둔 이름도 주지 않는다', () => {
  can.mockReturnValue({ status: 'ready', allowed: true });

  const { result, rerender } = renderHook(() => useOperatorNames(['u-1']));

  can.mockReturnValue({ status: 'ready', allowed: false });
  rerender();

  expect(result.current('u-1')).toBe('');
});
