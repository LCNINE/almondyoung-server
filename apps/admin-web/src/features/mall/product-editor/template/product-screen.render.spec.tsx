/** @jest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { loadEditor } from '../lib/load-editor';
import { loadedFixture } from '../lib/version.fixture';
import { ProductScreen } from './product-screen';

jest.mock('../lib/load-editor', () => ({ loadEditor: jest.fn() }));
jest.mock('./index', () => ({
  ProductEditor: ({ onReload }: { onReload: () => void }) => (
    <button onClick={onReload}>새 화면</button>
  ),
}));
jest.mock('../../products-detail/template', () => ({
  __esModule: true,
  default: () => <p>지금 화면</p>,
}));

const load = jest.mocked(loadEditor);
let client: QueryClient;

function mount(versionId: string | null) {
  return render(
    <QueryClientProvider client={client}>
      <ProductScreen masterId="m-1" versionId={versionId} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  load.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(cleanup);

describe('ProductScreen', () => {
  it('버전을 고르지 않으면 지금 화면을 바로 보여 준다', () => {
    mount(null);

    expect(screen.getByText('지금 화면')).toBeTruthy();
    expect(load).not.toHaveBeenCalled();
  });

  it('새 화면을 쓰지 않는 버전이면 지금 화면을 보여 준다', async () => {
    load.mockResolvedValue(null);
    mount('ver-1');

    expect(await screen.findByText('지금 화면')).toBeTruthy();
  });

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
});
