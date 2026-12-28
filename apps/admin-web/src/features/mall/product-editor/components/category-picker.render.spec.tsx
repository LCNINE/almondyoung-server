/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { toast } from 'sonner';
import { PermissionReadOnlyContext } from '@/components/auth/permission-read-only-context';
import { CategoryPicker, type CategoryChoice } from './category-picker';

const mockCreate = jest.fn();
const prepare = jest.fn();
let mockAllowed = true;

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
}));
jest.mock('@/hooks/use-permission', () => ({
  useCanRun: () => ({ status: 'ready', allowed: mockAllowed }),
  usePermissionCheck: () => ({
    blockedReason: () => (mockAllowed ? null : '권한이 없어요.'),
  }),
}));
jest.mock('@/lib/services/products/mutations', () => ({
  useCreateCategory: Object.assign(
    () => ({ mutateAsync: mockCreate, isPending: false }),
    { permission: ['catalog.category.write'] }
  ),
}));
jest.mock('@/lib/services/products/queries', () => ({
  useCategoryTree: () => ({
    data: {
      categories: [
        {
          id: 'nail',
          name: '네일',
          isActive: true,
          children: [{ id: 'gel', name: '젤', isActive: true, children: [] }],
        },
        { id: 'lash', name: '속눈썹', isActive: true, children: [] },
      ],
    },
  }),
}));

const changes: CategoryChoice[] = [];

let readOnlyReason: string | null = null;

function Harness({ initial }: { initial: CategoryChoice }) {
  const [value, setValue] = useState(initial);

  return (
    <PermissionReadOnlyContext.Provider value={readOnlyReason}>
      <CategoryPicker
        id="category"
        value={value}
        names={new Map()}
        readOnly={readOnlyReason !== null}
        saveWith={async (save) => {
          await prepare();

          return save();
        }}
        onChange={(change) =>
          setValue((current) => {
            const next = change(current);
            changes.push(next);

            return next;
          })
        }
      />
    </PermissionReadOnlyContext.Provider>
  );
}

function open(initial: CategoryChoice = { ids: [], primaryId: null }) {
  render(<Harness initial={initial} />);
  fireEvent.click(screen.getByText('고르거나 새로 만들기'));
}

function search(text: string) {
  fireEvent.change(screen.getByPlaceholderText('카테고리 이름으로 찾기'), {
    target: { value: text },
  });
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => {
  mockAllowed = true;
  readOnlyReason = null;
  mockCreate.mockReset();
  prepare.mockReset();
  prepare.mockResolvedValue(undefined);
  changes.length = 0;
});

afterEach(cleanup);

describe('CategoryPicker', () => {
  it('이름을 쓰는 동안 저장할 수 없게 되면 쓴 이름을 둔 채 만들기만 막는다', () => {
    const initial = { ids: [], primaryId: null };
    const { rerender } = render(<Harness initial={initial} />);
    fireEvent.click(screen.getByText('고르거나 새로 만들기'));
    fireEvent.click(screen.getByText('새 카테고리 만들기'));
    fireEvent.change(screen.getByLabelText(/카테고리 이름/), {
      target: { value: '왁스' },
    });
    readOnlyReason = '다른 탭에서 고치고 있어요.';
    rerender(<Harness initial={initial} />);

    expect(screen.getByLabelText(/카테고리 이름/)).toHaveProperty(
      'value',
      '왁스'
    );
    expect(screen.getByText('만들고 고르기')).toHaveProperty('disabled', true);
    expect(screen.getByRole('alert').textContent).toContain(readOnlyReason);
  });

  it('찾아서 고르면 첫 번째가 대표가 된다', () => {
    open();
    search('젤');

    expect(screen.queryByText('속눈썹')).toBeNull();

    fireEvent.click(screen.getByText('네일 / 젤'));

    expect(changes).toEqual([{ ids: ['gel'], primaryId: 'gel' }]);
  });

  it('트리에 없는 카테고리도 다른 것을 고를 때 남는다', () => {
    open({ ids: ['gone'], primaryId: 'gone' });
    fireEvent.click(screen.getByText('속눈썹'));

    expect(changes).toEqual([{ ids: ['lash', 'gone'], primaryId: 'gone' }]);
  });

  it('새로 만들면 바로 고른다', async () => {
    mockCreate.mockResolvedValue({ id: 'new' });
    open();
    search('왁싱');
    fireEvent.click(screen.getByText("'왁싱' 새로 만들기"));
    fireEvent.click(screen.getByText('만들고 고르기'));

    await waitFor(() =>
      expect(changes).toEqual([{ ids: ['new'], primaryId: 'new' }])
    );
    expect(mockCreate).toHaveBeenCalledWith({ name: '왁싱', parentId: null });
    expect(screen.getByText('왁싱')).toBeTruthy();
  });

  it('드래프트를 준비한 뒤에만 만들고, 기다리는 동안 두 번 만들지 않는다', async () => {
    let ready: () => void = () => undefined;
    prepare.mockReturnValue(
      new Promise<void>((resolve) => {
        ready = resolve;
      })
    );
    mockCreate.mockResolvedValue({ id: 'new' });
    open();
    search('왁싱');
    fireEvent.click(screen.getByText("'왁싱' 새로 만들기"));
    fireEvent.click(screen.getByText('만들고 고르기'));
    fireEvent.keyDown(screen.getByLabelText(/카테고리 이름/), {
      key: 'Enter',
    });

    expect(mockCreate).not.toHaveBeenCalled();

    await act(async () => ready());

    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(changes).toEqual([{ ids: ['new'], primaryId: 'new' }]);
  });

  it('드래프트를 준비하지 못하면 만들지 않고 이유를 알린다', async () => {
    prepare.mockRejectedValue(new Error('다른 직원이 이어받았어요.'));
    open();
    search('왁싱');
    fireEvent.click(screen.getByText("'왁싱' 새로 만들기"));
    await act(async () => {
      fireEvent.click(screen.getByText('만들고 고르기'));
    });

    expect(mockCreate).not.toHaveBeenCalled();
    expect(changes).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('다른 직원이 이어받았어요.');
    expect(screen.getByLabelText(/카테고리 이름/)).toHaveProperty(
      'value',
      '왁싱'
    );
  });

  it('만드는 동안 고른 것과 뺀 것을 되돌리지 않는다', async () => {
    let finish: (created: { id: string }) => void = () => undefined;
    mockCreate.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    open({ ids: ['gel', 'lash'], primaryId: 'gel' });
    search('왁싱');
    fireEvent.click(screen.getByText("'왁싱' 새로 만들기"));
    fireEvent.click(screen.getByText('만들고 고르기'));
    fireEvent.click(screen.getByLabelText('네일 / 젤 빼기'));

    await act(async () => {
      finish({ id: 'new' });
      await Promise.resolve();
    });

    expect(changes.at(-1)).toEqual({
      ids: ['lash', 'new'],
      primaryId: 'lash',
    });
  });

  it('같은 자리에 있는 이름이면 만들지 않고 고른다', async () => {
    open();
    fireEvent.click(screen.getByText('새 카테고리 만들기'));
    fireEvent.change(screen.getByLabelText(/카테고리 이름/), {
      target: { value: ' 속눈썹 ' },
    });
    fireEvent.click(screen.getByText('만들고 고르기'));

    await waitFor(() =>
      expect(changes).toEqual([{ ids: ['lash'], primaryId: 'lash' }])
    );
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('만들 권한이 없으면 만들기가 없다', () => {
    mockAllowed = false;
    open();

    expect(screen.queryByText('새 카테고리 만들기')).toBeNull();
  });
});
