/** @jest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { productQueryKeys } from '@/lib/services/products/query-keys';
import { SENTINEL_KEY } from '@/lib/navigation-guard';
import { createFakeLocks, installLocks } from '../lib/edit-lock.fixture';
import { loadEditor } from '../lib/load-editor';
import { toVersionPath } from '../lib/version-address';
import { loadedFixture } from '../lib/version.fixture';
import { ProductScreen } from './product-screen';

jest.mock('../lib/load-editor', () => ({ loadEditor: jest.fn() }));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('./index', () => ({
  ProductEditor: ({
    isOpenElsewhere,
    onReopen,
    onDraft,
  }: {
    isOpenElsewhere: boolean;
    onReopen: (versionId: string | null) => void;
    onDraft: (versionId: string) => void;
  }) => (
    <>
      <p>{isOpenElsewhere ? '다른 탭에서 여는 중' : '고칠 수 있음'}</p>
      <button onClick={() => onReopen('ver-1')}>새 화면</button>
      <button onClick={() => onReopen(null)}>판매 중 버전 열기</button>
      <button onClick={() => onDraft('ver-2')}>드래프트 만들기</button>
    </>
  ),
}));
jest.mock('../../products-detail/template', () => ({
  __esModule: true,
  default: () => <p>지금 화면</p>,
}));

const load = jest.mocked(loadEditor);
let client: QueryClient;

function app() {
  return (
    <QueryClientProvider client={client}>
      <ProductScreen masterId="m-1" />
    </QueryClientProvider>
  );
}

function mount(versionId: string | null) {
  window.history.replaceState(null, '', toVersionPath('m-1', versionId));

  return render(app());
}

beforeEach(() => {
  load.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(cleanup);

describe('ProductScreen', () => {
  it('버전을 고르지 않으면 판매 중 버전을 읽어 연다', async () => {
    load.mockResolvedValue(loadedFixture());
    mount(null);

    expect(await screen.findByText('새 화면')).toBeTruthy();
    expect(load).toHaveBeenCalledWith('m-1', null);
  });

  it('드래프트가 생기면 다시 읽지 않고 주소만 바꾼다', async () => {
    load.mockResolvedValue(loadedFixture());
    const { rerender } = mount(null);
    const editor = await screen.findByText('새 화면');

    fireEvent.click(screen.getByText('드래프트 만들기'));
    rerender(app());

    expect(window.location.search).toBe('?versionId=ver-2');
    expect(screen.getByText('새 화면')).toBe(editor);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('뒤로 가기를 막는 동안 옛 주소로 돌아가도 편집 화면을 버리지 않는다', async () => {
    load.mockResolvedValue(loadedFixture());
    const { rerender } = mount(null);
    const editor = await screen.findByText('새 화면');
    fireEvent.click(screen.getByText('드래프트 만들기'));
    window.history.replaceState(
      { [SENTINEL_KEY]: true },
      '',
      toVersionPath('m-1', null)
    );
    rerender(app());

    expect(window.location.search).toBe('?versionId=ver-2');
    expect(screen.getByText('새 화면')).toBe(editor);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('다른 드래프트로 가는 링크를 누르면 그 버전을 연다', async () => {
    load.mockResolvedValue(loadedFixture());
    const { rerender } = mount(null);
    await screen.findByText('새 화면');

    window.history.pushState(null, '', toVersionPath('m-1', 'ver-3'));
    rerender(app());

    expect(await screen.findByText('새 화면')).toBeTruthy();
    expect(load).toHaveBeenLastCalledWith('m-1', 'ver-3');
  });

  it('반영한 뒤에는 주소를 비우고 판매 중 버전을 새로 연다', async () => {
    load.mockResolvedValue(loadedFixture());
    mount('ver-1');
    fireEvent.click(await screen.findByText('판매 중 버전 열기'));

    expect(await screen.findByText('새 화면')).toBeTruthy();
    expect(window.location.search).toBe('');
    expect(load).toHaveBeenLastCalledWith('m-1', null);
  });

  it('새 화면을 쓰지 않는 버전이면 지금 화면을 보여 준다', async () => {
    load.mockResolvedValue(null);
    mount('ver-1');

    expect(await screen.findByText('지금 화면')).toBeTruthy();
  });

  it.each([
    ['ver-1', productQueryKeys.versionDetail('m-1', 'ver-1')],
    [null, productQueryKeys.master('m-1')],
  ])(
    '지금 화면을 보여 줄 때는 앞서 읽어 둔 상품을 쓰지 않는다: %s',
    async (versionId, detailKey) => {
      load.mockResolvedValue(null);
      client.setQueryData(detailKey, { name: '옛 이름' });
      client.setQueryData(['pricing', 'm-1'], { basePrice: 1000 });
      mount(versionId);
      await screen.findByText('지금 화면');

      expect(client.getQueryData(detailKey)).toBeUndefined();
      expect(client.getQueryState(['pricing', 'm-1'])?.isInvalidated).toBe(
        true
      );
    }
  );

  it('열 때마다 새로 읽고, 다 읽기 전에는 편집 화면을 띄우지 않는다', async () => {
    load.mockResolvedValue(loadedFixture());
    const { unmount } = mount('ver-1');

    expect(screen.queryByText('새 화면')).toBeNull();
    expect(await screen.findByText('새 화면')).toBeTruthy();

    unmount();
    mount('ver-1');

    expect(screen.queryByText('새 화면')).toBeNull();
    expect(await screen.findByText('새 화면')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('편집 화면이 다시 읽어 달라고 하면 새로 읽어 연다', async () => {
    load.mockResolvedValue(loadedFixture());
    mount('ver-1');

    fireEvent.click(await screen.findByText('새 화면'));

    expect(screen.queryByText('새 화면')).toBeNull();
    expect(await screen.findByText('새 화면')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('읽지 못하면 다시 시도할 수 있다', async () => {
    load.mockRejectedValueOnce(new Error('network'));
    load.mockResolvedValueOnce(loadedFixture());
    mount('ver-1');

    fireEvent.click(await screen.findByText('다시 시도'));

    expect(await screen.findByText('새 화면')).toBeTruthy();
  });

  describe('한 상품은 한 탭에서만 고친다', () => {
    const NAME = 'product-editor:m-1';
    let locks: ReturnType<typeof createFakeLocks>;

    beforeEach(() => {
      locks = createFakeLocks();
      installLocks(locks);
      load.mockResolvedValue(loadedFixture());
    });

    afterEach(async () => {
      cleanup();
      await act(async () => new Promise((done) => setTimeout(done)));
      installLocks(undefined);
    });

    it('잠금을 잡은 뒤에 읽어 연다', async () => {
      load.mockImplementation(async () => {
        expect(locks.held.has(NAME)).toBe(true);

        return loadedFixture();
      });
      mount('ver-1');

      expect(await screen.findByText('고칠 수 있음')).toBeTruthy();
    });

    it('화면이 스스로 다시 열려도 자기에게 막히지 않는다', async () => {
      mount('ver-1');
      fireEvent.click(await screen.findByText('새 화면'));

      expect(await screen.findByText('고칠 수 있음')).toBeTruthy();
      expect(load).toHaveBeenCalledTimes(2);
      expect(locks.held.has(NAME)).toBe(true);
    });

    it('다른 탭이 열고 있으면 그렇게 열고, 그 탭을 닫은 뒤 다시 열면 고칠 수 있다', async () => {
      const release = locks.takeInOtherTab(NAME);
      mount('ver-1');
      expect(await screen.findByText('다른 탭에서 여는 중')).toBeTruthy();

      release();
      fireEvent.click(screen.getByText('새 화면'));
      expect(await screen.findByText('고칠 수 있음')).toBeTruthy();
    });

    it('이 화면으로 고치지 않는 버전이면 잠금을 들고 있지 않는다', async () => {
      load.mockResolvedValue(null);
      mount('ver-1');
      await screen.findByText('지금 화면');
      await act(async () => new Promise((done) => setTimeout(done)));

      expect(locks.held.size).toBe(0);
    });
  });
});
