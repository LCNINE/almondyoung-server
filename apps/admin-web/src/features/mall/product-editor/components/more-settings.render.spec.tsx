/** @jest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
import { products } from '@/lib/api/domains';
import type { ProductAddonView } from '@/lib/types/dto/products';
import type { SaveWith, WorkState } from '../../use-report-work';
import { toEditorDraft } from '../model/editor-draft';
import { WriteBlocked, trackWrite, waitForWrites } from '../lib/open-writes';
import { loadedFixture, versionFixture } from '../lib/version.fixture';
import { MoreSettings } from './more-settings';

const mockVersion = versionFixture();

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
let mockReason: string | null = null;

jest.mock('@/hooks/use-permission', () => ({
  useCanRun: () => ({ status: 'ready', allowed: true }),
  usePermissionCheck: () => ({
    canRun: () => true,
    blockedReason: () => mockReason,
  }),
}));
jest.mock('@/lib/api/domains', () => ({
  products: {
    masters: { updateRequiresMembership: jest.fn() },
    versions: { getAddons: jest.fn(), saveAddons: jest.fn() },
    pricing: {
      versions: {
        getQuantityDiscount: jest.fn(),
        saveQuantityDiscount: jest.fn(),
      },
    },
  },
}));
jest.mock('@/lib/services/products/use-product-detail', () => ({
  useProductDetailSuspense: () => ({
    data: { source: 'version', status: 'draft', versionId: 'ver-1' },
  }),
}));
jest.mock('@/lib/services/products/queries', () => ({
  ...jest.requireActual<object>('@/lib/services/products/queries'),
  useVersionDetail: () => ({ data: mockVersion }),
  useActiveVersion: () => ({}),
  useAddonRecommendations: () => ({}),
}));
jest.mock('../../pricing-detail/use-variant-price-sets', () => ({
  useVariantPriceSets: () =>
    mockVersion.variants.map(() => ({
      data: { basePrice: 1000, membershipPrice: 900 },
    })),
}));
jest.mock('@/features/order/input/add-window/product-picker', () => ({
  ProductPicker: () => null,
}));
jest.mock('@/components/table/table-cells/product-thumbnail-cell', () => ({
  ProductThumbnailCell: () => null,
}));

const ADDON: ProductAddonView = {
  masterId: 'm-2',
  variantId: 'addon-1',
  label: null,
  sortOrder: 0,
  productName: '붓',
  optionText: '',
  price: 100,
  sellableQuantity: 1,
  thumbnail: null,
  isAddonOnly: true,
};

const getDiscount = jest.mocked(products.pricing.versions.getQuantityDiscount);
const saveDiscount = jest.mocked(
  products.pricing.versions.saveQuantityDiscount
);
const getAddons = jest.mocked(products.versions.getAddons);
const saveAddons = jest.mocked(products.versions.saveAddons);
const work: Record<'discount' | 'addons', WorkState> = {
  discount: 'settled',
  addons: 'settled',
};
const reporters = {
  discount: (next: WorkState) => {
    work.discount = next;
  },
  addons: (next: WorkState) => {
    work.addons = next;
  },
};

const onRefused = jest.fn();
const beforeSave = jest.fn<Promise<void>, []>();
const saveWith: SaveWith = async (save) => {
  await beforeSave();

  return save();
};
const sendWrite: SaveWith = (request) =>
  trackWrite('m-1', () => undefined, request);

function defer<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });

  return { promise, resolve, reject };
}

function Harness() {
  const [info, setInfo] = useState(toEditorDraft(loadedFixture()).info);

  return (
    <MoreSettings
      masterId="m-1"
      versionId="ver-1"
      info={info}
      reporters={reporters}
      onRefused={onRefused}
      sendWrite={sendWrite}
      saveWith={saveWith}
      onChange={(change) => setInfo((current) => ({ ...current, ...change }))}
    />
  );
}

function openFold(title: string) {
  const fold = screen.getByText(title).closest('details');

  if (!fold) {
    throw new Error(`${title} is missing`);
  }

  fold.open = true;
  fireEvent(fold, new Event('toggle'));
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  work.discount = 'settled';
  work.addons = 'settled';
  beforeSave.mockResolvedValue(undefined);
  getDiscount.mockResolvedValue({
    id: 'qd-1',
    enabled: true,
    startsOn: null,
    endsOn: null,
    tiers: [{ minQuantity: 3, regularRateBp: 500, membershipRateBp: 500 }],
  });
  getAddons.mockResolvedValue([ADDON]);
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Harness />
    </QueryClientProvider>
  );
  openFold('더 설정하기');
});

afterEach(cleanup);

describe('수량 할인', () => {
  async function edit() {
    openFold('수량 할인');
    fireEvent.change(await screen.findByLabelText('1구간 최소 수량'), {
      target: { value: '4' },
    });
  }

  it('판매 안 하는 옵션은 할인 결과에 넣지 않는다', async () => {
    const [stopped, ...rest] = mockVersion.variants;
    stopped.status = 'inactive';

    try {
      await edit();

      expect(
        screen.getByText(new RegExp(`펼치기 \\(${rest.length}개\\)`))
      ).toBeTruthy();
    } finally {
      stopped.status = 'active';
    }
  });

  it('고친 것, 저장 중, 저장 끝을 차례로 알린다', async () => {
    const save = defer<Awaited<ReturnType<typeof saveDiscount>>>();
    const refreshed = defer<Awaited<ReturnType<typeof getDiscount>>>();
    saveDiscount.mockReturnValue(save.promise);
    await edit();

    expect(work.discount).toBe('unsaved');

    fireEvent.click(screen.getByText('저장'));

    await waitFor(() => expect(work.discount).toBe('saving'));
    expect(screen.getByLabelText('1구간 최소 수량').matches(':disabled')).toBe(
      true
    );

    getDiscount.mockReturnValue(refreshed.promise);
    const saved = {
      id: 'qd-1',
      enabled: true,
      startsOn: null,
      endsOn: null,
      tiers: [{ minQuantity: 4, regularRateBp: 500, membershipRateBp: 500 }],
    };
    await act(async () => {
      save.resolve(saved);
      await Promise.resolve();
    });

    expect(work.discount).toBe('saving');

    await act(async () => {
      refreshed.resolve(saved);
      await Promise.resolve();
    });

    await waitFor(() => expect(work.discount).toBe('settled'));
    expect(toast.success).toHaveBeenCalledWith(
      '수량 할인을 저장했어요. 쇼핑몰에는 아직 안 보여요.'
    );
  });

  it('저장하지 못하면 실패로 남는다', async () => {
    saveDiscount.mockRejectedValue(new Error('저장 실패'));
    await edit();
    fireEvent.click(screen.getByText('저장'));

    await waitFor(() => expect(work.discount).toBe('failed'));
    expect(onRefused).toHaveBeenCalledWith(
      expect.objectContaining({ message: '저장 실패' })
    );

    fireEvent.change(screen.getByLabelText('1구간 최소 수량'), {
      target: { value: '3' },
    });

    expect(work.discount).toBe('settled');
  });
});

describe.each([
  ['수량 할인', 'discount', '1구간 최소 수량', '4', saveDiscount],
  ['추가 상품', 'addons', '붓 표시명', '작은 붓', saveAddons],
] as const)(
  '내 드래프트로 만들어야 하는 %s',
  (title, key, label, value, save) => {
    async function edit() {
      openFold(title);
      fireEvent.change(await screen.findByLabelText(label), {
        target: { value },
      });
    }

    it('만드는 동안 기다렸다가 보낸다', async () => {
      const claim = defer<void>();
      beforeSave.mockReturnValue(claim.promise);
      await edit();
      fireEvent.click(screen.getByText('저장'));

      await waitFor(() => expect(work[key]).toBe('saving'));
      expect(save).not.toHaveBeenCalled();
      expect(screen.getByLabelText(label).matches(':disabled')).toBe(true);

      await act(async () => claim.resolve());

      await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    });

    it('만들지 못하면 보내지 않고, 쓴 값을 둔 채 실패로 남긴다', async () => {
      beforeSave.mockRejectedValue(new Error('만들지 못했어요.'));
      await edit();
      fireEvent.click(screen.getByText('저장'));

      await waitFor(() => expect(work[key]).toBe('failed'));
      expect(save).not.toHaveBeenCalled();
      expect(screen.getByLabelText(label)).toHaveProperty('value', value);
      expect(toast.error).toHaveBeenCalledWith('만들지 못했어요.');
    });
  }
);

describe('수량 할인 지우기', () => {
  it('실패하면 칸을 눌렀다 떠나도 실패로 남고, 값을 바꾸면 저장 전이 된다', async () => {
    saveDiscount.mockRejectedValue(new Error(''));
    openFold('수량 할인');
    const quantity = await screen.findByLabelText('1구간 최소 수량');
    fireEvent.click(screen.getByText('구간표 삭제'));

    await waitFor(() => expect(work.discount).toBe('failed'));

    fireEvent.focus(quantity);
    fireEvent.blur(quantity);

    expect(work.discount).toBe('failed');

    fireEvent.change(quantity, { target: { value: '4' } });

    expect(work.discount).toBe('unsaved');
    expect(toast.error).toHaveBeenCalledWith(
      '저장하지 못했어요. 다시 시도해 주세요.'
    );
  });
});

describe('추가 상품', () => {
  async function edit() {
    openFold('추가 상품');
    fireEvent.change(await screen.findByLabelText('붓 표시명'), {
      target: { value: '작은 붓' },
    });
  }

  it('고친 것, 저장 중, 저장 끝을 차례로 알린다', async () => {
    const save = defer<ProductAddonView[]>();
    saveAddons.mockReturnValue(save.promise);
    await edit();

    expect(work.addons).toBe('unsaved');

    fireEvent.click(screen.getByText('저장'));

    await waitFor(() => expect(work.addons).toBe('saving'));

    await act(async () => {
      save.resolve([{ ...ADDON, label: '작은 붓' }]);
      await Promise.resolve();
    });

    await waitFor(() => expect(work.addons).toBe('settled'));
  });

  it('저장하지 못하면 실패로 남는다', async () => {
    saveAddons.mockRejectedValue(new Error('저장 실패'));
    await edit();
    fireEvent.click(screen.getByText('저장'));

    await waitFor(() => expect(work.addons).toBe('failed'));
    expect(onRefused).toHaveBeenCalledWith(
      expect.objectContaining({ message: '저장 실패' })
    );
  });
});

it('사용방법은 여러 줄로 쓴다', () => {
  openFold('상품정보 표');
  const field = screen.getByLabelText('사용방법');
  fireEvent.change(field, { target: { value: '① 바른다\n② 말린다' } });

  expect(field.tagName).toBe('TEXTAREA');
  expect(field).toHaveProperty('value', '① 바른다\n② 말린다');
});

describe('공급가', () => {
  function paste(value: string) {
    fireEvent.change(screen.getByLabelText('공급가'), { target: { value } });
  }

  it('쉼표가 있는 금액은 그대로 받는다', () => {
    paste('12,500');

    expect(screen.getByDisplayValue('12,500')).toBeTruthy();
  });

  it('원 표시는 떼고 숫자만 넘긴다', () => {
    paste('\u20A912,500');

    expect(screen.getByLabelText('공급가')).toHaveProperty('value', '12,500');

    paste('700원');

    expect(screen.getByLabelText('공급가')).toHaveProperty('value', '700');
  });

  it('쉼표를 쓰는 도중에는 기다리고, 틀린 채로 나가면 처음 값으로 돌아간다', () => {
    const input = screen.getByLabelText('공급가');
    paste('700');
    fireEvent.focus(input);
    paste('1,8');

    expect(input).toHaveProperty('value', '1,8');
    expect(screen.queryByText('0 이상의 숫자만 넣어 주세요.')).toBeNull();

    fireEvent.blur(input);

    expect(input).toHaveProperty('value', '700');
    expect(screen.getByText('0 이상의 숫자만 넣어 주세요.')).toBeTruthy();
  });

  it('0원은 받는다', () => {
    paste('0');

    expect(screen.getByLabelText('공급가')).toHaveProperty('value', '0');
    expect(screen.queryByText('0 이상의 숫자만 넣어 주세요.')).toBeNull();
  });

  it.each(['12.50', '-100', '1e3', '만원', ','])(
    '%s 는 다른 금액으로 바꾸지 않고 받지 않는다',
    (value) => {
      paste('700');
      paste(value);

      expect(screen.getByLabelText('공급가')).toHaveProperty('value', '700');
      expect(screen.getByText('0 이상의 숫자만 넣어 주세요.')).toBeTruthy();

      paste('');

      expect(screen.getByLabelText('공급가')).toHaveProperty('value', '');
      expect(screen.queryByText('0 이상의 숫자만 넣어 주세요.')).toBeNull();
    }
  );
});

it('드래프트가 없는 판매 중 상품은 보여 주기만 하고, 누르면 드래프트를 만든다', async () => {
  cleanup();
  const onPrepare = jest.fn();
  getDiscount.mockResolvedValue(null);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MoreSettings
        masterId="m-1"
        versionId="ver-1"
        info={toEditorDraft(loadedFixture()).info}
        reporters={reporters}
        live={versionFixture({ status: 'active' })}
        onPrepare={onPrepare}
        sendWrite={sendWrite}
        onChange={jest.fn()}
      />
    </QueryClientProvider>
  );
  openFold('더 설정하기');
  openFold('수량 할인');

  fireEvent.click(await screen.findByText('드래프트 만들고 고치기'));

  expect(onPrepare).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('저장')).toBeNull();
});

it('볼 수만 있으면 수량 할인을 고치거나 드래프트를 만들게 하지 않는다', async () => {
  cleanup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MoreSettings
        masterId="m-1"
        versionId="ver-1"
        info={toEditorDraft(loadedFixture()).info}
        reporters={reporters}
        live={versionFixture({ status: 'active' })}
        isViewOnly
        onPrepare={jest.fn()}
        sendWrite={sendWrite}
        onChange={jest.fn()}
      />
    </QueryClientProvider>
  );
  openFold('더 설정하기');
  openFold('수량 할인');
  await waitFor(() =>
    expect(screen.queryByText('수량 할인을 불러오고 있어요.')).toBeNull()
  );

  expect(screen.queryByText('저장')).toBeNull();
  expect(screen.queryByText('드래프트 만들고 고치기')).toBeNull();
});

describe('멤버십 전용 구매', () => {
  const save = jest.mocked(products.masters.updateRequiresMembership);
  const LABEL = '멤버십 전용 구매';

  function mountLive(send = sendWrite) {
    cleanup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MoreSettings
          masterId="m-1"
          versionId="ver-1"
          info={toEditorDraft(loadedFixture()).info}
          reporters={reporters}
          live={versionFixture({ status: 'active' })}
          sendWrite={send}
          onChange={onChange}
        />
      </QueryClientProvider>
    );
    openFold('더 설정하기');
  }

  const onChange = jest.fn();

  beforeEach(() => {
    mockReason = null;
  });

  it('팔지 않는 상품에는 없다', () => {
    expect(screen.queryByLabelText(LABEL)).toBeNull();
  });

  it('바로 적용된다고 묻고, 확인해야 바꾼다', async () => {
    save.mockResolvedValue(undefined);
    mountLive();
    fireEvent.click(screen.getByLabelText(LABEL));

    expect(screen.getByRole('alertdialog').textContent).toMatch(
      /바로 적용돼요.*품절로 보여요/
    );
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(save).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText(LABEL));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '바로 켜기' }));
    });

    expect(save).toHaveBeenCalledWith('m-1', true);
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByLabelText(LABEL).getAttribute('aria-checked')).toBe(
        'true'
      )
    );
  });

  it('바꾸는 동안 다시 여는 화면은 끝나기를 기다린다', async () => {
    const saving = defer<void>();
    save.mockReturnValue(saving.promise);
    mountLive();
    fireEvent.click(screen.getByLabelText(LABEL));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '바로 켜기' }));
    });
    const reopened = jest.fn();
    const waiting = waitForWrites('m-1').then(reopened);
    await act(async () => Promise.resolve());

    expect(reopened).not.toHaveBeenCalled();

    await act(async () => saving.resolve());
    await waiting;

    expect(reopened).toHaveBeenCalledTimes(1);
  });

  it('바꾸지 못하면 원래대로 두고 알려 준다', async () => {
    save.mockRejectedValue(new Error('fail'));
    mountLive();
    fireEvent.click(screen.getByLabelText(LABEL));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '바로 켜기' }));
    });

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByLabelText(LABEL).getAttribute('aria-checked')).toBe(
      'false'
    );
  });

  it('묻는 동안 쓸 수 없게 되면 보내지 않는다', async () => {
    mountLive((request) =>
      trackWrite(
        'm-1',
        () => {
          throw new WriteBlocked('다른 탭에서 고치고 있어요.');
        },
        request
      )
    );
    fireEvent.click(screen.getByLabelText(LABEL));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '바로 켜기' }));
    });

    expect(save).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });

  it('권한이 없으면 묻지 않는다', () => {
    mockReason = '권한 없음';
    mountLive();
    fireEvent.click(screen.getByLabelText(LABEL));

    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
