/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useEffect, type ComponentProps, type ReactElement } from 'react';
import { toast } from 'sonner';
import { products } from '@/lib/api/domains';
import { uploadFileToFileService } from '@/lib/api/domains/files/upload.client';
import { guardedNavigate } from '@/lib/navigation-guard';
import type { ProductDescriptionCard } from '../../products-detail/components/description';
import type { WorkState } from '../../use-report-work';
import {
  WriteBlocked,
  trackWrite as mockTrackWrite,
  waitForWrites,
} from '../lib/open-writes';
import type { EditorForm, HeldInput, LoadedEditor } from '../lib/save-plan';
import type { SaveState } from '../lib/save-queue';
import { putSeed, takeSeed } from '../lib/seed-store';
import { undoToast } from '../lib/undo-toast.fixture';
import { loadedFixture, versionFixture } from '../lib/version.fixture';
import {
  BLOCK_REASONS,
  type ViewOnly,
  type WriteBlock,
} from '../lib/editor-saver';
import { NEW_POLICY } from '../model/sale-mode';
import { ProductEditor } from './index';

const mockPush = jest.fn();
const mockPublish = jest.fn();
const mockTakeOver = jest.fn();
const mockFlush = jest.fn();
const mockSchedule = jest.fn();
const mockReport: Partial<
  Record<
    'description' | 'discount' | 'addons',
    ((work: WorkState) => void) | undefined
  >
> = {};
const reload = jest.fn();
const mockPrepare = jest.fn();
const mockReportRefusal = jest.fn();
let mockOwnerId: string | null = 'me';
const mockDelete = jest.fn();
const mockRefetchNames = jest.fn();
let mockStaffNames: {
  data?: Map<string, string>;
  isError: boolean;
  isFetching: boolean;
  refetch: jest.Mock;
};
let mockMe: string | undefined = 'me';
let mockBlock: WriteBlock | null = null;
const mockIsDraftLeft = () => false;
let mockUsesRealDescription = false;
let mockHeldStock = false;
let mockLinked = false;
let mockPicks: ReadonlyMap<string, string> = new Map();
let mockHeldIds: ReadonlySet<string> = new Set();
let mockState: SaveState = 'idle';
let mockRules: LoadedEditor['rules'] | undefined;
let mockHeld: HeldInput[] = [];
let mockDenied: string[] = [];
let mockReportNewSkus: (work: WorkState) => void;
let mockUnknownRows: ReadonlySet<string> = new Set();
let mockGetForm: () => EditorForm;
let mockContentChange: 'edited' | 'replaced' | null = null;
let mockSaveWith: (save: () => Promise<unknown>) => Promise<unknown>;
let mockUpdateForm: (update: (form: EditorForm) => EditorForm) => void;

function mockAssertWritable(
  viewOnly: ViewOnly | null,
  passes: WriteBlock[] = []
) {
  const block = mockBlock ?? viewOnly;

  if (block && !passes.includes(block)) {
    throw new WriteBlocked(BLOCK_REASONS[block]);
  }
}

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockPush,
    refresh: jest.fn(),
  }),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}));
jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/hooks/use-permission', () => ({
  useCanRun: () => ({ status: 'ready', allowed: true }),
  usePermissionCheck: () => ({
    can: () => true,
    canRun: () => true,
    blockedReason: (...actions: { permission: string[] }[]) =>
      mockDenied.some((key) =>
        actions.some(({ permission }) => permission.includes(key))
      )
        ? '권한 없음'
        : null,
  }),
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_IMAGE_CONTEXT_ID: 'product-image',
  isUploadRejection: () => false,
  uploadFileToFileService: jest.fn(),
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string | null) => (id ? `/files/${id}` : null),
}));
jest.mock('@/lib/utils/image-crop', () => ({
  loadImage: async () => ({ naturalWidth: 100, naturalHeight: 100 }),
  cropImageToArea: async (file: File) => file,
}));
jest.mock('react-easy-crop', () => ({
  __esModule: true,
  default: function Cropper({
    onCropComplete,
  }: {
    onCropComplete: (area: object, pixels: object) => void;
  }) {
    useEffect(() => {
      const area = { x: 0, y: 0, width: 100, height: 100 };
      onCropComplete(area, area);
    }, [onCropComplete]);

    return null;
  },
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: mockMe && { id: mockMe } }),
}));
jest.mock('@/lib/services/users/queries', () => ({
  useStaffNames: () => mockStaffNames,
}));
jest.mock('@/lib/services/products/mutations', () => ({
  useRefreshProductVersion: () => jest.fn(),
  usePublishProductVersion: Object.assign(
    () => ({ mutateAsync: mockPublish, isPending: false }),
    { permission: ['catalog.product.write'] }
  ),
  useDeleteDraftProductVersion: Object.assign(
    () => ({ mutateAsync: mockDelete, isPending: false }),
    { permission: ['catalog.product.write'] }
  ),
  useTakeOverDraftVersion: Object.assign(
    () => ({ mutateAsync: mockTakeOver, isPending: false }),
    { permission: ['catalog.product.write'] }
  ),
  useUpdateMasterVersion: Object.assign(() => ({}), {
    permission: ['catalog.product.write'],
  }),
  useReplaceVersionPricingRules: Object.assign(() => ({}), {
    permission: ['catalog.price.write'],
  }),
}));
jest.mock('@/lib/services/matching/mutations', () => ({
  useUpdateVariantStockPolicy: () => ({}),
  useBulkUpsertVariantMatching: Object.assign(() => ({}), {
    permission: ['order.matching.write'],
  }),
}));
jest.mock('@/lib/services/inventory/mutations', () => ({
  useCreateSku: Object.assign(() => ({}), {
    permission: ['inventory.master.write'],
  }),
}));
jest.mock('../lib/use-editor-save', () => ({
  useEditorSave: (input: {
    loaded: LoadedEditor;
    viewOnly: ViewOnly | null;
    getForm: () => EditorForm;
    updateForm: (update: (form: EditorForm) => EditorForm) => void;
    reportNewSkus: (work: WorkState) => void;
  }) => {
    mockReportNewSkus = input.reportNewSkus;
    mockGetForm = input.getForm;
    mockUpdateForm = input.updateForm;

    return {
      state: mockState,
      schedule: mockSchedule,
      flush: mockFlush,
      getHeld: () => mockHeld,
      retry: mockFlush,
      getDraftError: () => null,
      block: mockBlock ?? input.viewOnly,
      getBlock: () => mockBlock ?? input.viewOnly,
      getOwnerId: () => mockOwnerId,
      countHeld: () => 0,
      readStock: async () => ({ items: new Map(), heldIds: mockHeldIds }),
      prepare: mockPrepare,
      sendWrite: (request: () => Promise<unknown>) =>
        mockTrackWrite(
          'm-1',
          () => mockAssertWritable(input.viewOnly),
          request
        ),
      sendOverOwner: (request: () => Promise<unknown>) =>
        mockTrackWrite(
          'm-1',
          () =>
            mockAssertWritable(input.viewOnly, ['othersDraft', 'takenOver']),
          request
        ),
      isReady: () => true,
      getContentChange: () => mockContentChange,
      isDraftLeft: mockIsDraftLeft,
      reportRefusal: mockReportRefusal,
      getLive: () => undefined,
      getRules: () =>
        mockRules === undefined ? input.loaded.rules : mockRules,
      getLinkConflicts: () => [],
      getUnknownRows: () => mockUnknownRows,
      hasHeldStock: () => mockHeldStock,
      arePicksLinked: (picks: ReadonlyMap<string, string>) => {
        mockPicks = picks;

        return mockLinked;
      },
    };
  },
}));
jest.mock('../components/sku-results', () => ({
  SkuResults: () => null,
  useSkuResults: () => undefined,
}));
jest.mock(
  '../../../inventory/skus/components/sku-form-dialog/delivery-profile-select',
  () => ({ DeliveryProfileSelect: () => null })
);
jest.mock('../components/category-picker', () => ({
  CategoryPicker: () => null,
}));
jest.mock('../components/shipping-section', () => ({
  ShippingSection: () => null,
}));
jest.mock('../components/more-settings', () => ({
  MoreSettings: ({
    reporters,
    saveWith,
    isViewOnly,
  }: {
    saveWith: typeof mockSaveWith;
    reporters?: typeof mockReport;
    isViewOnly: boolean;
  }) => {
    mockReport.discount = reporters?.discount;
    mockReport.addons = reporters?.addons;
    mockSaveWith = saveWith;

    return <p>더 설정하기 {isViewOnly ? '보기만' : '고치기'}</p>;
  },
}));
jest.mock('../../products-detail/components/description', () => ({
  ProductDescriptionCard: (
    props: ComponentProps<typeof ProductDescriptionCard>
  ) => {
    mockReport.description = props.onWorkChange;

    if (mockUsesRealDescription) {
      const { ProductDescriptionCard: Card } = jest.requireActual<
        typeof import('../../products-detail/components/description')
      >('../../products-detail/components/description');

      return <Card {...props} />;
    }

    return <p>상세설명 {props.blockedReason ?? '고치기'}</p>;
  },
}));
jest.mock('@/lib/hooks/use-in-viewport', () => ({
  useInViewport: () => true,
}));
jest.mock(
  '../../products-detail/components/description/use-ai-prompt-presets',
  () => ({
    SELECTED_PRESET_STORAGE_KEY: 'preset',
    useAiPromptPresets: () => ({
      presets: [],
      isLoaded: true,
      refresh: jest.fn(),
    }),
  })
);
jest.mock(
  '../../products-detail/components/description/product-description-preview',
  () => ({ ProductDescriptionPreview: () => null })
);
jest.mock(
  '../../products-detail/components/description/product-description-markdown',
  () => ({ ProductDescriptionMarkdown: () => null })
);
jest.mock(
  '../../products-detail/components/version-lifecycle-actions/bulk-session-notice',
  () => ({ BulkSessionNotice: () => <p>일괄 세션 안내</p> })
);

const upload = jest.mocked(uploadFileToFileService);

const UPLOADED = {
  id: '',
  url: '',
  fileName: '',
  size: 1,
  status: '',
  isPublic: true,
};

function mount(loaded: LoadedEditor = loadedFixture()) {
  return render(<ProductEditor loaded={loaded} onReopen={reload} />);
}

function photosOf(form: EditorForm) {
  return [
    form.basics.thumbnailFileId,
    ...(form.basics.additionalImageFileIds ?? []),
  ];
}

function withPhotos(count: number) {
  return loadedFixture({
    version: versionFixture({
      images: Array.from({ length: count }, (_, index) => ({
        id: `image-${index}`,
        fileId: `p${index + 1}`,
        isPrimary: index === 0,
        sortOrder: index,
      })),
    }),
  });
}

function guarded(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

function withoutSku() {
  const loaded = loadedFixture();
  loaded.matchings?.forEach((item) => {
    item.matching = null;
  });

  return loaded;
}

function asMade() {
  const [variant] = versionFixture().variants;
  const loaded = loadedFixture({
    version: versionFixture({
      name: '새 상품',
      description: null,
      brand: null,
      categories: [],
      images: [],
      optionGroups: [],
      variants: [{ ...variant, isDefault: true, optionValues: [] }],
    }),
    rules: { basePriceRules: [], membershipPriceRules: [] },
  });
  loaded.matchings?.forEach((item) => {
    item.matching = null;
    item.stockPolicy = NEW_POLICY;
  });

  return loaded;
}

class FakePointerEvent extends MouseEvent {
  readonly isPrimary: boolean;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.isPrimary = init.isPrimary ?? false;
  }
}

function rect(x: number, y: number, width: number, height: number): DOMRect {
  const box = {
    x,
    y,
    width,
    height,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
  };

  return { ...box, toJSON: () => box };
}

let scrolled = 0;
let visibleWidth = 1000;

beforeAll(() => {
  URL.createObjectURL = () => 'blob:1';
  URL.revokeObjectURL = jest.fn();
  Object.defineProperty(window, 'PointerEvent', { value: FakePointerEvent });

  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.getBoundingClientRect = function () {
    if (this instanceof HTMLUListElement) {
      return rect(-scrolled, 0, 300, 100);
    }

    if (this.querySelector(':scope > ul [data-photo]')) {
      return rect(0, 0, visibleWidth, 100);
    }

    const index = this.parentElement
      ? [...this.parentElement.children].indexOf(this)
      : 0;

    return this instanceof HTMLLIElement
      ? rect(index * 100 - scrolled, 0, 100, 100)
      : rect(0, 0, 0, 0);
  };
});

beforeEach(() => {
  mockUnknownRows = new Set();
  jest.clearAllMocks();
  window.history.replaceState(null, '');
  mockState = 'idle';
  mockRules = undefined;
  mockOwnerId = 'me';
  mockBlock = null;
  mockMe = 'me';
  mockStaffNames = {
    data: new Map([['staff-1', '김직원']]),
    isError: false,
    isFetching: false,
    refetch: mockRefetchNames,
  };
  mockContentChange = null;
  mockHeldStock = false;
  mockUsesRealDescription = false;
  mockLinked = false;
  mockHeldIds = new Set();
  mockPrepare.mockResolvedValue(undefined);
  mockHeld = [];
  mockDenied = [];
  scrolled = 0;
  visibleWidth = 1000;
  mockFlush.mockResolvedValue(undefined);
  mockPublish.mockResolvedValue({});
  mockDelete.mockResolvedValue({});
});

afterEach(cleanup);

describe('판매 시작', () => {
  it('판매가가 비면 발행하지 않고 채우러 가게 한다', () => {
    mount(
      loadedFixture({ rules: { basePriceRules: [], membershipPriceRules: [] } })
    );
    fireEvent.click(screen.getByText('판매 시작'));

    expect(screen.getByText('아직 채울 곳이 있어요')).toBeTruthy();
    expect(screen.getAllByText('채우러 가기')).toHaveLength(1);
    expect(screen.queryByText('그래도 시작')).toBeNull();
    expect(mockFlush).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('채우러 가기를 누르면 창을 닫고 그 칸으로 간다', async () => {
    mount(loadedFixture({ version: versionFixture({ name: '' }) }));
    fireEvent.click(screen.getByText('판매 시작'));
    fireEvent.click(screen.getByText('채우러 가기'));

    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText(/상품명/))
    );
    expect(screen.queryByText('아직 채울 곳이 있어요')).toBeNull();
  });

  it('재고 연결만 빠지면 그래도 시작할 수 있다', async () => {
    mount(withoutSku());
    fireEvent.click(screen.getByText('판매 시작'));

    expect(screen.getByText('이대로 시작할까요?')).toBeTruthy();
    expect(
      screen.getByText(
        '재고를 연결하지 않은 옵션은 주문이 들어와도 출고할 수 없어요.'
      )
    ).toBeTruthy();

    fireEvent.click(screen.getByText('그래도 시작'));

    await waitFor(() => expect(mockPublish).toHaveBeenCalledTimes(1));
  });

  it('저장이 끝난 뒤에만 발행한다', async () => {
    let finish: () => void = () => undefined;
    mockFlush.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    mount();
    fireEvent.click(screen.getByText('판매 시작'));
    fireEvent.click(screen.getAllByText('판매 시작')[1]);

    await act(async () => Promise.resolve());

    expect(mockFlush).toHaveBeenCalledTimes(1);
    expect(mockPublish).not.toHaveBeenCalled();

    await act(async () => {
      finish();
      await Promise.resolve();
    });

    expect(mockPublish).toHaveBeenCalledWith({
      masterId: 'm-1',
      versionId: 'ver-1',
      expectedActiveVersionId: null,
      expectedOwnerId: mockOwnerId,
    });
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith('/mall/products-list/m-1')
    );
  });

  it('확인하는 동안 다른 직원이 이어받았으면 창을 닫고 알려 준다', async () => {
    const taken = {
      response: { status: 409, data: { code: 'DRAFT_OWNER_CHANGED' } },
    };
    mockPublish.mockRejectedValue(taken);
    mockReportRefusal.mockImplementation(() => {
      mockBlock = 'takenOver';
    });
    mount();
    fireEvent.click(screen.getByText('판매 시작'));
    await act(async () => {
      fireEvent.click(screen.getAllByText('판매 시작')[1]);
    });

    expect(mockReportRefusal).toHaveBeenCalledWith(taken);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByText('다른 직원이 이어서 작성하고 있어요.')
    ).toBeTruthy();
  });

  it.each(['discount', 'addons'] as const)(
    '%s 를 고치기 시작하면 고칠 드래프트부터 준비한다',
    (key) => {
      mount();
      act(() => mockReport[key]?.('settled'));
      expect(mockPrepare).not.toHaveBeenCalled();

      act(() => mockReport[key]?.('unsaved'));
      expect(mockPrepare).toHaveBeenCalledTimes(1);
    }
  );

  describe('따로 저장하는 칸은', () => {
    it('드래프트를 준비한 뒤에 보내고, 다시 여는 화면은 그 저장을 기다린다', async () => {
      let ready: () => void = () => undefined;
      let finish: () => void = () => undefined;
      const order: string[] = [];
      mockPrepare.mockReturnValue(
        new Promise<void>((resolve) => {
          ready = resolve;
        })
      );
      mount();
      const saving = mockSaveWith(() => {
        order.push('save');

        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      });
      const reopened = waitForWrites('m-1').then(() => order.push('reopen'));
      await act(async () => new Promise((resolve) => setTimeout(resolve)));
      expect(order).toEqual([]);

      ready();
      await act(async () => new Promise((resolve) => setTimeout(resolve)));
      expect(order).toEqual(['save']);

      finish();
      await Promise.all([saving, reopened]);

      expect(order).toEqual(['save', 'reopen']);
    });

    it('드래프트를 준비하지 못하면 보내지 않고 이유를 알린다', async () => {
      const save = jest.fn();
      mockPrepare.mockRejectedValue(new Error('준비하지 못했어요'));
      mount();

      await expect(mockSaveWith(save)).rejects.toThrow('준비하지 못했어요');
      expect(save).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['edited', 'ver-1'],
    ['replaced', null],
  ] as const)(
    '처음 고칠 때 연 내용이 달라졌으면(%s) 다시 열고, 다시 넣으라고 알린다',
    (change, reopenedId) => {
      const { rerender } = mount();
      expect(reload).not.toHaveBeenCalled();

      mockContentChange = change;
      rerender(<ProductEditor loaded={loadedFixture()} onReopen={reload} />);

      expect(reload.mock.calls).toEqual([[reopenedId]]);
      expect(jest.mocked(toast.error).mock.calls).toEqual([
        [
          '그 사이 다른 곳에서 이 상품을 바꿨어요.',
          expect.objectContaining({
            description:
              '바뀐 내용으로 다시 열어요. 방금 고친 내용은 저장하지 않았으니 다시 넣어 주세요.',
          }),
        ],
      ]);
    }
  );

  it('드래프트를 준비하기 전에는 사진을 올리지 않는다', async () => {
    upload.mockRejectedValue(new Error('올리지 못했다'));
    let ready: () => void = () => undefined;
    mockPrepare.mockReturnValue(
      new Promise<void>((resolve) => {
        ready = resolve;
      })
    );
    mount();
    fireEvent.change(screen.getByLabelText('사진 추가'), {
      target: { files: [new File(['a'], 'a.png', { type: 'image/png' })] },
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve)));
    expect(upload).not.toHaveBeenCalled();

    await act(async () => ready());
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('저장이 실패하면 발행하지 않는다', async () => {
    mockFlush.mockRejectedValue(new Error('저장 실패'));
    mount();
    fireEvent.click(screen.getByText('판매 시작'));
    fireEvent.click(screen.getAllByText('판매 시작')[1]);

    expect(
      await screen.findByText('저장하지 못해서 판매를 시작하지 않았어요.')
    ).toBeTruthy();
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('일괄 세션이 잠근 버전에는 판매 시작이 없다', () => {
    mount(
      loadedFixture({ version: versionFixture({ bulkSessionId: 'bulk-1' }) })
    );

    expect(screen.queryByText('판매 시작')).toBeNull();
    expect(screen.getByText('일괄 세션 안내')).toBeTruthy();
  });
});

describe('따로 저장하는 곳', () => {
  it.each<['description' | 'discount' | 'addons', string, WorkState, string]>([
    ['description', '상세설명', 'unsaved', '저장하지 않았어요'],
    ['discount', '수량 할인', 'saving', '저장하고 있어요'],
    ['addons', '추가 상품', 'failed', '저장하지 못했어요'],
  ])(
    '%s 을 저장하기 전에는 판매를 시작하지 않고 어디인지 알려 준다',
    async (key, label, work, text) => {
      mount();
      act(() => mockReport[key]?.(work));
      fireEvent.click(screen.getByText('판매 시작'));

      expect(screen.getByText('아직 저장하지 않은 곳이 있어요')).toBeTruthy();
      expect(
        within(screen.getByRole('alertdialog')).getByText(label)
      ).toBeTruthy();
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.getByText('보러 가기')).toBeTruthy();
      expect(screen.getAllByText('판매 시작')).toHaveLength(1);
      expect(guarded()).toBe(true);

      act(() => mockReport[key]?.('settled'));
      fireEvent.click(screen.getAllByText('판매 시작')[1]);

      await waitFor(() => expect(mockPublish).toHaveBeenCalledTimes(1));
    }
  );

  it('보러 가기를 누르면 상세설명으로 간다', async () => {
    mount();
    act(() => mockReport.description?.('unsaved'));
    fireEvent.click(screen.getByText('판매 시작'));
    fireEvent.click(screen.getByText('보러 가기'));

    await waitFor(() =>
      expect(document.activeElement?.id).toBe('editor-description')
    );
  });

  it('쓰기만 하고 추가하지 않은 옵션 값이 있으면 멈추고 그 칸으로 보낸다', async () => {
    mount();
    const input = screen.getByPlaceholderText(/값 쓰기/);
    fireEvent.change(input, { target: { value: '블랙' } });

    expect(guarded()).toBe(true);

    fireEvent.click(screen.getByText('판매 시작'));
    const dialog = within(screen.getByRole('alertdialog'));

    expect(dialog.getByText('옵션 값')).toBeTruthy();
    expect(dialog.getByText('쓰고 추가하지 않았어요')).toBeTruthy();
    expect(dialog.queryByText('판매 시작')).toBeNull();

    fireEvent.click(dialog.getByText('보러 가기'));

    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.change(input, { target: { value: '' } });

    expect(guarded()).toBe(false);
  });

  it('추가하지 않은 칸이 여럿이면 저마다 번호가 다르고 첫 칸으로 간다', async () => {
    mount();
    fireEvent.click(screen.getByText(/다른 옵션 종류 더하기/));
    const inputs = screen.getAllByPlaceholderText(/값 쓰기/);
    fireEvent.change(inputs[1], { target: { value: 'S' } });
    fireEvent.change(inputs[0], { target: { value: '블랙' } });

    expect(new Set(inputs.map((input) => input.id)).size).toBe(2);

    fireEvent.click(screen.getByText('판매 시작'));
    fireEvent.click(screen.getByText('보러 가기'));

    await waitFor(() => expect(document.activeElement).toBe(inputs[0]));
  });

  it('쓰던 옵션 종류를 지우면 남은 글자로 치지 않는다', () => {
    mount();
    fireEvent.click(screen.getByText(/다른 옵션 종류 더하기/));
    fireEvent.change(screen.getAllByPlaceholderText(/값 쓰기/)[1], {
      target: { value: 'S' },
    });

    expect(guarded()).toBe(true);

    fireEvent.click(screen.getAllByText('종류 지우기')[1]);

    expect(guarded()).toBe(false);
  });

  it('저장을 기다리는 사이에 바뀐 것이 있어도 발행하지 않는다', async () => {
    let finish: () => void = () => undefined;
    mockFlush.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    mount();
    fireEvent.click(screen.getByText('판매 시작'));
    fireEvent.click(screen.getAllByText('판매 시작')[1]);
    act(() => mockReport.discount?.('saving'));

    await act(async () => {
      finish();
      await Promise.resolve();
    });

    expect(mockPublish).not.toHaveBeenCalled();
    expect(screen.getByText('아직 저장하지 않은 곳이 있어요')).toBeTruthy();
  });

  it('나중에 이어 쓰기도 저장하지 않은 곳이 있으면 묻는다', async () => {
    mount();
    act(() => mockReport.addons?.('unsaved'));
    fireEvent.click(screen.getByText('나중에 이어 쓰기'));

    fireEvent.click(await screen.findByText('나가기'));

    expect(mockPush).toHaveBeenCalledWith('/mall/products-list');
  });
});

describe('읽지 못한 판매가', () => {
  it('모두 채웠다고 하지 않고, 저장한 뒤 다시 읽게 한다', async () => {
    mount(loadedFixture({ rules: null }));

    expect(screen.queryByText('모두 채웠어요')).toBeNull();
    expect(screen.getByText('확인하지 못한 곳이 있어요')).toBeTruthy();
    expect(
      within(screen.getByRole('navigation')).getByText('확인 못 함')
    ).toBeTruthy();

    fireEvent.click(screen.getByText('다시 확인하기'));

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(mockFlush).toHaveBeenCalledTimes(1);
  });

  it('저장하지 못하면 다시 읽기 전에 묻는다', async () => {
    mockFlush.mockRejectedValue(new Error('저장 실패'));
    mount(loadedFixture({ rules: null }));
    fireEvent.click(screen.getByText('다시 확인하기'));

    expect(await screen.findByText('나가기')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('판매가를 읽지 못했으면 비었을 때 시작되지 않는다고 알린다', () => {
    mount(loadedFixture({ rules: null }));
    fireEvent.click(screen.getByText('판매 시작'));

    expect(
      screen.getByText(
        '판매가를 확인하지 못했어요. 판매가가 없거나 0원인 옵션이 있으면 시작되지 않아요.'
      )
    ).toBeTruthy();
    expect(screen.getByText('그래도 시작')).toBeTruthy();
  });
});

describe('저장 표시', () => {
  it('저장하지 못하면 알리고 다시 시도할 수 있다', () => {
    mockState = 'error';
    mockFlush.mockRejectedValue(new Error('저장 실패'));
    mount();

    expect(
      screen.getByText('저장하지 못했어요. 다시 시도해 주세요.')
    ).toBeTruthy();

    fireEvent.click(screen.getByText('다시 시도'));

    expect(mockFlush).toHaveBeenCalledTimes(1);
  });

  it.each<[SaveState, HeldInput[], boolean]>([
    ['saving', [], true],
    ['error', [], true],
    ['idle', ['name'], true],
    ['saved', [], false],
  ])('%s 상태와 보류 %j 이면 떠날 때 묻는지: %s', (state, held, asks) => {
    mockState = state;
    mockHeld = held;
    mount();

    expect(guarded()).toBe(asks);

    const go = jest.fn();
    act(() => guardedNavigate(go));

    expect(go).toHaveBeenCalledTimes(asks ? 0 : 1);

    if (asks) {
      fireEvent.click(screen.getByText('계속 쓰기'));

      expect(go).not.toHaveBeenCalled();

      act(() => guardedNavigate(go));
      fireEvent.click(screen.getByText('나가기'));

      expect(go).toHaveBeenCalledTimes(1);
    }
  });

  it('저장을 미뤄 둔 이유를 알려 준다', () => {
    mockHeld = ['name'];
    mount();

    expect(
      screen.getByText('상품명이 비어 있어서 아직 저장하지 않았어요.')
    ).toBeTruthy();
    expect(screen.queryByText('바꾼 내용은 저절로 저장돼요.')).toBeNull();
  });

  it('고친 값은 바로 읽을 수 있고, 번호만 채울 때는 저장을 예약하지 않는다', () => {
    mount();
    fireEvent.change(screen.getByLabelText(/상품명/), {
      target: { value: '새 이름 ' },
    });

    expect(mockGetForm().basics.name).toBe('새 이름');
    expect(mockSchedule).toHaveBeenCalledTimes(1);

    act(() =>
      mockUpdateForm((form) => ({
        ...form,
        rows: form.rows.map((row) => ({ ...row, variantId: 'var-9' })),
      }))
    );

    expect(mockGetForm().rows[0].variantId).toBe('var-9');
    expect(mockGetForm().basics.name).toBe('새 이름');
    expect(mockSchedule).toHaveBeenCalledTimes(1);
  });
});

describe('상품 사진', () => {
  it('대표로를 누르면 맨 앞으로 가고 원래 대표는 추가 사진 맨 앞이 된다', () => {
    mount();
    fireEvent.click(screen.getAllByText('대표로')[1]);

    expect(mockGetForm().basics.thumbnailFileId).toBe('p3');
    expect(mockGetForm().basics.additionalImageFileIds).toEqual(['p1', 'p2']);
    expect(mockSchedule).toHaveBeenCalled();
  });

  it('대표를 지우면 다음 사진이 대표가 된다', () => {
    mount();
    fireEvent.click(screen.getByLabelText('대표 사진 지우기'));

    expect(photosOf(mockGetForm())).toEqual(['p2', 'p3']);
  });

  it('지운 사진을 되돌려도 그 사이 바뀐 것은 남는다', () => {
    mount();
    fireEvent.click(screen.getByLabelText('대표 사진 지우기'));
    fireEvent.change(screen.getByLabelText(/상품명/), {
      target: { value: '새 이름' },
    });

    expect(jest.mocked(toast).mock.calls[0][0]).toBe(
      '대표 사진을 지웠어요. 다음 사진이 대표가 돼요.'
    );

    undoToast(0);

    expect(photosOf(mockGetForm())).toEqual(['p1', 'p2', 'p3']);
    expect(mockGetForm().basics.name).toBe('새 이름');
  });

  it('두 장을 지운 뒤 먼저 지운 것만 되돌리면 나중에 지운 것은 돌아오지 않는다', () => {
    mount();
    fireEvent.click(screen.getByLabelText('대표 사진 지우기'));
    fireEvent.click(screen.getByLabelText('대표 사진 지우기'));
    undoToast(0);

    expect(photosOf(mockGetForm())).toEqual(['p1', 'p3']);
  });

  it('지운 사진을 되돌려도 그 뒤에 바꾼 순서는 남는다', () => {
    mount(withPhotos(4));
    fireEvent.click(screen.getByLabelText('대표 사진 지우기'));
    fireEvent.click(screen.getAllByText('대표로')[1]);
    undoToast(0);

    expect(photosOf(mockGetForm())).toEqual(['p1', 'p4', 'p2', 'p3']);
  });

  it('그 사이 사진이 다 차면 되돌리지 않고 알린다', async () => {
    upload.mockResolvedValue({ ...UPLOADED, id: 'n1' });
    mount(withPhotos(6));
    fireEvent.click(screen.getByLabelText('6번째 사진 지우기'));
    fireEvent.change(screen.getByLabelText('사진 추가'), {
      target: { files: [new File(['1'], 'n1')] },
    });
    await waitFor(() => expect(photosOf(mockGetForm())).toHaveLength(6));
    undoToast(0);

    expect(photosOf(mockGetForm())).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
      'p5',
      'n1',
    ]);
    expect(toast.error).toHaveBeenCalledWith(
      '사진이 6장이라 되돌리지 못했어요. 한 장을 지우고 다시 넣어 주세요.'
    );
  });

  it('올리는 동안 쓴 글과 바꾼 순서를 지킨다', async () => {
    let finish: () => void = () => undefined;
    upload.mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ ...UPLOADED, id: 'n1' });
      })
    );
    mount();
    fireEvent.change(screen.getByLabelText('사진 추가'), {
      target: { files: [new File(['1'], 'n1')] },
    });
    fireEvent.change(screen.getByLabelText(/상품명/), {
      target: { value: '새 이름' },
    });
    fireEvent.click(screen.getAllByText('대표로')[1]);

    expect(guarded()).toBe(true);

    await act(async () => {
      finish();
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(photosOf(mockGetForm())).toEqual(['p3', 'p1', 'p2', 'n1'])
    );
    expect(mockGetForm().basics.name).toBe('새 이름');
    expect(guarded()).toBe(false);
  });

  async function drag(name: RegExp, from: number, to: number, clientY: number) {
    const start = { clientX: from, clientY: 50, button: 0, isPrimary: true };
    const near = { ...start, clientX: from > to ? from - 20 : from + 20 };
    const end = { ...start, clientX: to, clientY };
    fireEvent.pointerDown(screen.getByLabelText(name), start);
    await act(async () => {
      fireEvent.pointerMove(document, near);
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.pointerMove(document, end);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await act(async () => {
      fireEvent.pointerUp(document, end);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }

  it.each([
    ['사진 줄 안에', 10, ['p3', 'p1', 'p2']],
    ['사진 줄 밖에', 400, ['p1', 'p2', 'p3']],
  ])('끌어서 %s 놓는다', async (_, clientY, expected) => {
    mount();
    await drag(/^3번째 사진\./, 250, 20, clientY);

    expect(photosOf(mockGetForm())).toEqual(expected);
  });

  it.each([
    ['보이는 자리에', 50, ['p1', 'p3', 'p2']],
    ['가려진 자리에', -50, ['p1', 'p2', 'p3']],
  ])('옆으로 넘긴 줄에서 %s 놓는다', async (_, to, expected) => {
    scrolled = to < 0 ? 200 : 100;
    visibleWidth = 250;
    mount();
    await drag(/^3번째 사진\./, to < 0 ? 50 : 150, to, 50);

    expect(photosOf(mockGetForm())).toEqual(expected);
  });

  it('화면을 떠난 뒤 늦게 올라온 사진과 되돌리기는 아무것도 바꾸지 않는다', async () => {
    let finish: () => void = () => undefined;
    upload.mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve({ ...UPLOADED, id: 'n1' });
      })
    );
    const { unmount } = mount();
    fireEvent.click(screen.getByLabelText('대표 사진 지우기'));
    fireEvent.change(screen.getByLabelText('사진 추가'), {
      target: { files: [new File(['1'], 'n1')] },
    });
    const left = mockGetForm();
    unmount();
    mockSchedule.mockClear();

    undoToast(0);
    await act(async () => {
      finish();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockGetForm()).toEqual(left);
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('방향키로 순서를 바꾼다', () => {
    mount();
    fireEvent.keyDown(screen.getByLabelText(/^2번째 사진\./), {
      key: 'ArrowRight',
    });

    expect(photosOf(mockGetForm())).toEqual(['p1', 'p3', 'p2']);
  });

  it('사진이 6장이면 사진 추가가 없다', () => {
    mount(withPhotos(6));

    expect(screen.queryByText('사진 추가')).toBeNull();
  });

  it('6장을 넘는 사진은 올리지 않는다', async () => {
    upload.mockImplementation((file) =>
      Promise.resolve({ ...UPLOADED, id: file.name })
    );
    mount(withPhotos(5));
    fireEvent.change(screen.getByLabelText('사진 추가'), {
      target: { files: [new File(['1'], 'n1'), new File(['2'], 'n2')] },
    });

    await waitFor(() =>
      expect(photosOf(mockGetForm())).toEqual([
        'p1',
        'p2',
        'p3',
        'p4',
        'p5',
        'n1',
      ])
    );
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

describe('위에 붙는 머리글', () => {
  const height = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetHeight'
  );

  afterEach(() => {
    if (height) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    }
  });

  it('앱 상단 바 아래에 붙고, 가려지는 만큼 스크롤 자리를 비운다', () => {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return this instanceof HTMLElement && this.matches('header') ? 80 : 0;
      },
    });
    const { unmount } = mount();
    const header = document.querySelector('header');
    const root = document.documentElement;

    expect(header?.className).toContain('lg:top-[58px]');
    expect(header?.className).not.toContain('top-0');
    expect(root.style.getPropertyValue('--editor-top')).toBe('150px');
    expect(root.style.scrollPaddingTop).toBe('var(--editor-top)');
    expect(screen.getByLabelText('남은 일').className).toContain(
      'top-(--editor-top)'
    );

    unmount();

    expect(root.style.getPropertyValue('--editor-top')).toBe('');
    expect(root.style.scrollPaddingTop).toBe('');
  });
});

describe('남은 일', () => {
  it('빠진 곳의 수를 보여 준다', () => {
    mount(withoutSku());

    expect(screen.getByText('1가지 남았어요')).toBeTruthy();
    expect(screen.getByText('2개 남음')).toBeTruthy();
  });

  it('다 채우면 모두 채웠다고 한다', () => {
    mount();

    expect(screen.getByText('모두 채웠어요')).toBeTruthy();
  });
});

describe('옵션 표', () => {
  it('판매가를 쓰면 저장을 예약한다', () => {
    mount();
    fireEvent.change(screen.getByLabelText('값1 판매가'), {
      target: { value: '1500' },
    });

    expect(mockGetForm().rows[0].price).toBe(1500);
    expect(mockSchedule).toHaveBeenCalledTimes(1);
  });

  it('옵션 이름을 고치면 표의 이름도 바뀌고 가격은 남는다', () => {
    mount();
    fireEvent.change(screen.getByLabelText('옵션 이름 값1'), {
      target: { value: '레드' },
    });

    expect(screen.getByLabelText('레드 판매가')).toHaveProperty(
      'value',
      '1,000'
    );
    expect(mockSchedule).toHaveBeenCalledTimes(1);
  });

  it('가격 권한이 없으면 판매가와 멤버십가는 읽기만 한다', () => {
    mockDenied = ['catalog.price.write'];
    mount();

    expect(screen.queryByLabelText('값1 판매가')).toBeNull();
    expect(screen.queryByLabelText('값1 멤버십가')).toBeNull();
    expect(screen.getByText('1,000원')).toBeTruthy();
    expect(screen.getByLabelText('값1 판매 방식')).toBeTruthy();
  });

  it('재고 권한이 없으면 판매 방식은 읽기만 한다', () => {
    mockDenied = ['order.matching.write'];
    mount();

    expect(screen.queryByLabelText('값1 판매 방식')).toBeNull();
    expect(screen.getByLabelText('값1 판매가')).toBeTruthy();
  });

  it.each(['catalog.price.write', 'order.matching.write'])(
    '%s 권한이 없으면 옵션 종류와 값은 바꾸지 못하고 이유를 알려 준다',
    (permission) => {
      mockDenied = [permission];
      mount();

      expect(screen.queryByRole('button', { name: '종류 지우기' })).toBeNull();
      expect(screen.queryByPlaceholderText(/값 쓰기/)).toBeNull();
      expect(
        screen.getByText(
          '옵션을 바꾸면 가격과 재고 연결도 바뀌어서 지금은 볼 수만 있어요. 권한 없음'
        )
      ).toBeTruthy();
      expect(screen.getByLabelText(/^상품명/)).toHaveProperty(
        'readOnly',
        false
      );
    }
  );

  it('상품을 고칠 권한이 없으면 가격 권한이 있어도 더 설정하기는 보기만 한다', () => {
    mockDenied = ['catalog.product.write'];
    mount();

    expect(screen.getByText('더 설정하기 보기만')).toBeTruthy();
  });

  it('두 권한이 모두 있으면 옵션을 바꾼다', () => {
    mount();

    expect(screen.getByRole('button', { name: '종류 지우기' })).toBeTruthy();
    expect(screen.queryByText(/지금은 볼 수만 있어요/)).toBeNull();
  });

  it('권한이 없어 저장하지 못한 내용이 있으면 저장했다고 하지 않는다', () => {
    mockState = 'saved';
    mockHeld = ['denied'];
    mount();

    expect(
      screen.getByText('바꿀 권한이 없어서 저장하지 못한 내용이 있어요.')
    ).toBeTruthy();
    expect(screen.queryByText(/방금 저장했어요/)).toBeNull();
    expect(guarded()).toBe(true);
  });

  it('재고를 만들 권한이 없으면 연결만 할 수 있다', () => {
    mockDenied = ['inventory.master.write'];
    mount(withoutSku());

    expect(
      screen.getByRole('button', { name: '이름이 같은 재고 연결하기' })
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '없는 재고 만들기' })
    ).toBeNull();
  });

  it('새 재고가 만들어졌는지 모르면 판매 시작과 나가기를 막는다', () => {
    mount(withoutSku());
    expect(guarded()).toBe(false);
    mockUnknownRows = new Set(['existing-v-1']);
    act(() => mockReportNewSkus('failed'));

    expect(guarded()).toBe(true);
    expect(screen.getByRole('button', { name: '다시 확인하기' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '판매 시작' }));
    expect(screen.getByText('만들어졌는지 확인하지 못했어요')).toBeTruthy();
  });

  it('출시 예정으로 바꾸면 서버에 있던 출시일을 쓴다', () => {
    const loaded = loadedFixture();
    loaded.matchings?.forEach((item) => {
      item.stockPolicy = {
        ...item.stockPolicy,
        comingSoonDate: '2027-01-01',
        restockDate: '2027-02-01',
      };
    });
    mount(loaded);
    const select = screen.getByLabelText('값1 판매 방식');
    fireEvent.change(select, { target: { value: 'comingSoon' } });

    expect(mockGetForm().rows[0].date).toBe('2027-01-01');

    fireEvent.change(select, { target: { value: 'stock' } });

    expect(mockGetForm().rows[0].date).toBe('2027-02-01');
  });

  it('남은 일에서 누르면 비어 있는 첫 칸으로 간다', () => {
    const loaded = loadedFixture();
    loaded.rules?.basePriceRules.pop();
    mount(loaded);
    fireEvent.click(screen.getByRole('button', { name: /^판매가/ }));

    expect(document.activeElement).toBe(screen.getByLabelText('값2 판매가'));
  });

  it('가격 규칙이 있으면 저장한 뒤 가격 규칙 화면으로 간다', async () => {
    const loaded = loadedFixture();
    loaded.rules?.basePriceRules.forEach((rule) => {
      rule.operationType = 'scale';
    });
    mount(loaded);
    fireEvent.click(screen.getByLabelText('값1 가격 규칙에서 고치기'));

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith('/mall/pricing/m-1?versionId=ver-1')
    );
    expect(mockFlush).toHaveBeenCalledTimes(1);
  });
});

describe('옵션 사진', () => {
  it('고른 사진은 넣기 전까지 저장하지 않은 것으로 보고, 넣으면 저장한다', async () => {
    mount();
    const name = mockGetForm().groups[0].values[0].displayName;
    fireEvent.click(screen.getByText('사진 여러 장 올리기'));
    fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
      target: {
        files: [new File(['x'], `${name}.jpg`, { type: 'image/jpeg' })],
      },
    });

    expect(guarded()).toBe(true);
    expect(mockSchedule).not.toHaveBeenCalled();

    upload.mockResolvedValue({ ...UPLOADED, id: 'option-photo' });
    fireEvent.click(screen.getByText('사진 1장 넣기'));

    await waitFor(() =>
      expect(mockGetForm().groups[0].values[0].imageFileId).toBe('option-photo')
    );
    expect(mockSchedule).toHaveBeenCalled();
    await waitFor(() => expect(guarded()).toBe(false));
  });

  function holdUploads() {
    const finish: ((id: string) => void)[] = [];
    upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish.push((id) => resolve({ ...UPLOADED, id }));
        })
    );

    return finish;
  }

  it('여러 장을 올리는 중에 화면을 떠나면 늦게 온 결과를 넣지 않고 더 올리지 않는다', async () => {
    const values = Array.from({ length: 6 }, (_, index) => ({
      id: `v-${index + 1}`,
      optionGroupId: 'g-1',
      displayName: `값${index + 1}`,
      sortOrder: index + 1,
    }));
    const finish = holdUploads();
    const { unmount } = mount(
      loadedFixture({
        version: versionFixture({
          optionGroups: [
            { id: 'g-1', displayName: '색상', sortOrder: 1, values },
          ],
        }),
      })
    );
    fireEvent.click(screen.getByText('사진 여러 장 올리기'));
    fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
      target: {
        files: values.map(
          ({ displayName }) =>
            new File(['x'], `${displayName}.jpg`, { type: 'image/jpeg' })
        ),
      },
    });
    fireEvent.click(screen.getByText('사진 6장 넣기'));
    await waitFor(() => expect(finish).toHaveLength(4));
    unmount();
    await act(async () => finish.forEach((resolve) => resolve('late')));

    expect(upload).toHaveBeenCalledTimes(4);
    expect(
      mockGetForm().groups[0].values.some((value) => value.imageFileId)
    ).toBe(false);
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('한 장을 자르는 중에 화면을 떠나면 늦게 온 결과를 넣지 않는다', async () => {
    const finish = holdUploads();
    const { unmount } = mount();
    fireEvent.click(screen.getByLabelText('값1 사진 넣기'));
    fireEvent.change(screen.getByLabelText('옵션 사진 한 장'), {
      target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] },
    });

    expect(guarded()).toBe(true);

    fireEvent.click(await screen.findByText('이대로 넣기'));
    await waitFor(() => expect(finish).toHaveLength(1));
    unmount();
    await act(async () => finish[0]('late'));

    expect(mockGetForm().groups[0].values[0].imageFileId).toBeFalsy();
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('올리지 못한 사진이 남으면 판매를 시작하지 않고 그 자리로 보낸다', async () => {
    mount();
    const name = mockGetForm().groups[0].values[0].displayName;
    fireEvent.click(screen.getByText('사진 여러 장 올리기'));
    fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
      target: {
        files: [new File(['x'], `${name}.jpg`, { type: 'image/jpeg' })],
      },
    });
    upload.mockRejectedValue(new Error('presign failed (status: 500)'));
    fireEvent.click(screen.getByText('사진 1장 넣기'));
    await screen.findByText('올리지 못했어요');
    fireEvent.click(screen.getByText('닫기'));
    fireEvent.click(screen.getByText('판매 시작'));

    expect(screen.getByText('옵션 사진')).toBeTruthy();
    expect(screen.getByText('저장하지 못했어요')).toBeTruthy();

    fireEvent.click(screen.getByText('보러 가기'));

    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain(
        '옵션 사진 1장을 올리지 못했어요.'
      )
    );
    expect(mockPublish).not.toHaveBeenCalled();
  });
});

it('내 드래프트인지 알기 전에는 시작할 때 고른 내용을 넣지 않고 두었다가 알게 되면 넣는다', () => {
  putSeed('ver-1', { name: '고른 이름', skus: [], values: [] });
  mockMe = undefined;
  const loaded = asMade();
  const { rerender } = mount(loaded);
  expect(mockGetForm().basics.name).toBe('새 상품');

  mockMe = 'me';
  rerender(<ProductEditor loaded={loaded} onReopen={reload} />);

  expect(mockGetForm().basics.name).toBe('고른 이름');
  expect(toast.error).not.toHaveBeenCalled();
});

describe('재고로 시작하면', () => {
  const LINKED = '고른 재고를 연결했어요.';
  const STARTED = '이제 가격을 써 주세요.';

  function open() {
    putSeed('ver-1', {
      name: '젤',
      skus: [{ id: 'sku-1', name: '젤' }],
      values: [],
    });
    const loaded = asMade();
    const { rerender } = mount(loaded);

    return (state: SaveState) => {
      mockState = state;
      rerender(<ProductEditor loaded={loaded} onReopen={reload} />);
    };
  }

  const told = () => jest.mocked(toast).mock.calls.map(([text]) => text);

  it('고른 줄의 연결을 저장한 뒤에만 연결했다고 한다', () => {
    const save = open();
    save('saving');
    save('error');
    expect(told()).toEqual([STARTED]);

    mockLinked = true;
    save('saving');
    save('saved');
    save('saving');
    save('saved');
    expect(told()).toEqual([STARTED, LINKED]);
    expect([...mockPicks]).toEqual(
      mockGetForm().rows.flatMap(({ key, sku }) =>
        sku?.id === 'sku-1' ? [[key, 'sku-1']] : []
      )
    );
    expect(mockPicks.size).toBeGreaterThan(0);
  });

  it('저장됐는데 고른 대로 연결된 것이 아니면 그 뒤로도 말하지 않는다', () => {
    const save = open();
    save('saving');
    save('saved');
    mockLinked = true;
    save('saving');
    save('saved');

    expect(told()).toEqual([STARTED]);
  });
});

describe('반영하지 않은 재고 연결이나 판매 방식이 있으면', () => {
  const LABEL = '디지털 상품처럼 재고를 세지 않아요';
  const REASON = /쇼핑몰에 반영하거나 원래대로 되돌린 뒤에 고를 수 있어요/;

  it('디지털 상품으로 바꿀 수 없고 먼저 할 일을 옆에 알린다', () => {
    mockHeldStock = true;
    mount();
    const field = screen.getByRole('checkbox', { name: LABEL });

    expect(field).toHaveProperty('disabled', true);
    expect(field.getAttribute('aria-describedby')).toBe(
      screen.getByText(REASON).id
    );
  });

  it('없으면 바꿀 수 있고 이유를 보이지 않는다', () => {
    mount();

    expect(screen.getByRole('checkbox', { name: LABEL })).toHaveProperty(
      'disabled',
      false
    );
    expect(screen.queryByText(REASON)).toBeNull();
  });
});

describe('디지털 상품으로 바꾸면', () => {
  const LABEL = '디지털 상품처럼 재고를 세지 않아요';

  function save(state: SaveState, rerender: (ui: ReactElement) => void) {
    mockState = state;
    rerender(<ProductEditor loaded={loadedFixture()} onReopen={reload} />);
  }

  it('저장한 뒤에 다시 열어 디지털 상품 화면으로 간다', () => {
    const { rerender } = mount();
    fireEvent.click(screen.getByLabelText(LABEL));
    save('saving', rerender);
    expect(reload).not.toHaveBeenCalled();

    save('saved', rerender);
    expect(reload.mock.calls).toEqual([['ver-1']]);
  });

  it('저장하지 못했거나 다른 곳에 쓰던 내용이 있으면 그대로 둔다', () => {
    const { rerender } = mount();
    fireEvent.click(screen.getByLabelText(LABEL));
    save('error', rerender);
    mockHeld = ['denied'];
    save('saved', rerender);
    mockHeld = [];
    act(() => mockReport.description?.('unsaved'));
    save('saved', rerender);

    expect(reload).not.toHaveBeenCalled();
  });

  it('상세설명 창이 열려 있으면 다 저장했어도 닫은 뒤에 간다', () => {
    mockUsesRealDescription = true;
    const { rerender } = mount();
    fireEvent.click(screen.getByLabelText(LABEL));
    fireEvent.click(screen.getByRole('button', { name: '편집' }));
    save('saved', rerender);
    expect(reload).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(reload.mock.calls).toEqual([['ver-1']]);
  });

  it('판매 시작 창이 열려 있으면 닫은 뒤에 간다', () => {
    const { rerender } = mount();
    fireEvent.click(screen.getByLabelText(LABEL));
    fireEvent.click(screen.getByText('판매 시작'));
    save('saved', rerender);
    expect(reload).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

it('판매를 시작하는 동안 나갔으면 다른 화면으로 보내지 않는다', async () => {
  let finish: () => void = () => undefined;
  mockPublish.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const { unmount } = mount();
  fireEvent.click(screen.getByText('판매 시작'));
  await act(async () => {
    fireEvent.click(screen.getAllByText('판매 시작')[1]);
  });
  expect(mockPublish).toHaveBeenCalled();
  expect(guarded()).toBe(true);
  unmount();

  const read = jest.fn();
  const waited = waitForWrites('m-1').then(read);
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();

  await act(async () => finish());
  await waited;

  expect(read).toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
});

it('한 줄씩 고쳐 한 번에 반영할 수 있는 수를 넘었으면 반영하지 않고 몇 개까지인지 알려 준다', async () => {
  mockHeldIds = new Set(Array.from({ length: 501 }, (_, index) => `${index}`));
  jest.spyOn(products.versions, 'getById').mockResolvedValue(versionFixture());
  jest.spyOn(products.versions, 'getAddons').mockResolvedValue([]);
  jest
    .spyOn(products.pricing.versions, 'getQuantityDiscount')
    .mockResolvedValue(null);
  const loaded = loadedFixture();
  jest
    .spyOn(products.pricing.versions, 'getRules')
    .mockResolvedValue(
      loaded.rules ?? { basePriceRules: [], membershipPriceRules: [] }
    );
  mount({
    ...loaded,
    live: loadedFixture({
      version: versionFixture({ id: 'ver-live', status: 'active' }),
    }),
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '쇼핑몰에 반영' }));
  });

  expect(
    await screen.findByText(
      '판매 중인 옵션은 재고 연결과 판매 방식을 한 번에 500개까지 바꿀 수 있어요. 500개까지만 바꿔서 반영한 뒤 나머지를 바꿔 주세요.'
    )
  ).toBeTruthy();
  expect(mockPublish).not.toHaveBeenCalled();
});

describe('저장이 멈추면', () => {
  const STOPS = [
    'takenOver',
    'appliedElsewhere',
    'optionsChanged',
    'contentChanged',
  ] as const;

  it.each(STOPS)('%s: 모든 칸이 볼 수만 있게 바뀐다', (block) => {
    mockBlock = block;
    mount();

    expect(screen.getByLabelText(/^상품명/)).toHaveProperty('readOnly', true);
    expect(screen.queryByLabelText('값1 판매가')).toBeNull();
    expect(screen.queryByLabelText('값1 판매 방식')).toBeNull();
    expect(screen.getByText('더 설정하기 보기만')).toBeTruthy();
    expect(screen.getByText('저장을 멈췄어요.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '판매 시작' })).toBeNull();
  });

  it('화면이 다시 그려지기 전에 들어온 입력은 받지 않고 이유를 알린다', () => {
    mount();
    mockBlock = 'optionsChanged';
    fireEvent.change(screen.getByLabelText('값1 판매가'), {
      target: { value: '1500' },
    });

    expect(mockGetForm().rows[0].price).toBe(1000);
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(BLOCK_REASONS.optionsChanged, {
      id: 'optionsChanged',
    });
  });

  it('드래프트를 지우기 전에 멈췄으면 지우지 않는다', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: '드래프트 지우기' }));
    mockFlush.mockImplementation(async () => {
      mockBlock = 'takenOver';
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '지우기' }));
    });

    expect(mockDelete).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(BLOCK_REASONS.takenOver);
  });
});

describe('기다린 뒤에 멈춘 것을 알면 보내지 않는다', () => {
  it('따로 저장하는 칸', async () => {
    const save = jest.fn();
    mount();
    mockPrepare.mockImplementation(async () => {
      mockBlock = 'takenOver';
    });

    await expect(mockSaveWith(save)).rejects.toThrow(BLOCK_REASONS.takenOver);
    expect(save).not.toHaveBeenCalled();
  });

  it('작성자를 확인한 뒤의 드래프트 지우기', async () => {
    mount();
    jest
      .spyOn(products.versions, 'listByMaster')
      .mockImplementation(async () => {
        mockBlock = 'takenOver';

        return [
          {
            id: 'ver-1',
            masterId: 'm-1',
            version: 1,
            status: 'draft',
            name: '젤 네일',
            parentVersionId: null,
            children: [],
            createdAt: '',
            updatedAt: '',
            draftOwnerId: 'me',
          },
        ];
      });
    fireEvent.click(screen.getByRole('button', { name: '드래프트 지우기' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '지우기' }));
    });

    expect(mockDelete).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(BLOCK_REASONS.takenOver);
  });

  it('다른 탭이 잠근 드래프트 이어받기', async () => {
    mount(
      loadedFixture({ version: versionFixture({ draftOwnerId: 'staff-1' }) })
    );
    fireEvent.click(screen.getByRole('button', { name: '이어서 작성하기' }));
    const dialog = await screen.findByRole('alertdialog');
    mockBlock = 'otherTab';
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: '이어서 작성하기' })
      );
    });

    expect(mockTakeOver).not.toHaveBeenCalled();
    expect(within(dialog).getByText(BLOCK_REASONS.otherTab)).toBeTruthy();
  });
});

describe('창에 쓰는 동안 저장이 멈추면', () => {
  type Dialog = {
    open: () => void | Promise<void>;
    content: () => HTMLElement;
    submit: string | RegExp;
    close: () => void;
  };

  const DIALOGS: [string, Dialog][] = [
    [
      '한 번에 넣기',
      {
        open: () => {
          fireEvent.click(screen.getByText('가격·판매 방식 넣기'));
          fireEvent.change(
            within(screen.getByRole('dialog')).getByLabelText('판매가'),
            { target: { value: '7,700' } }
          );
        },
        content: () => screen.getByDisplayValue('7,700'),
        submit: /개에 넣기$/,
        close: () => fireEvent.click(screen.getByText('취소')),
      },
    ],
    [
      '새 재고 만들기',
      {
        open: () => {
          fireEvent.click(screen.getByLabelText('값1 재고 고르기'));
          fireEvent.click(screen.getByText('새 재고로 만들기'));
          fireEvent.change(screen.getByLabelText(/재고 이름/), {
            target: { value: '쓰던 재고' },
          });
        },
        content: () => screen.getByDisplayValue('쓰던 재고'),
        submit: '만들고 연결하기',
        close: () => fireEvent.click(screen.getByText('취소')),
      },
    ],
    [
      '옵션 사진 여러 장',
      {
        open: () => {
          const name = mockGetForm().groups[0].values[0].displayName;
          fireEvent.click(screen.getByText('사진 여러 장 올리기'));
          fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
            target: {
              files: [new File(['x'], `${name}.jpg`, { type: 'image/jpeg' })],
            },
          });
        },
        content: () => screen.getByText('1장 중 1장을 넣을 거예요'),
        submit: '사진 1장 넣기',
        close: () => {
          fireEvent.click(screen.getByText('취소'));
          fireEvent.click(screen.getByText('넣지 않고 닫기'));
        },
      },
    ],
    [
      '옵션 사진 자르기',
      {
        open: async () => {
          fireEvent.click(screen.getByLabelText('값1 사진 넣기'));
          fireEvent.change(screen.getByLabelText('옵션 사진 한 장'), {
            target: {
              files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })],
            },
          });
          await screen.findByText('이대로 넣기');
        },
        content: () => screen.getByText('사진 자르기'),
        submit: '이대로 넣기',
        close: () => fireEvent.click(screen.getByText('취소')),
      },
    ],
  ];

  async function stopIn(dialog: Dialog, block: WriteBlock) {
    const loaded = withoutSku();
    const { rerender } = mount(loaded);
    await dialog.open();
    mockBlock = block;
    mockContentChange = block === 'contentChanged' ? 'edited' : null;
    rerender(<ProductEditor loaded={loaded} onReopen={reload} />);

    expect(dialog.content()).toBeTruthy();
    expect(screen.getByText(dialog.submit).closest('button')).toHaveProperty(
      'disabled',
      true
    );
    expect(
      within(screen.getByRole('dialog')).getByText(BLOCK_REASONS[block])
    ).toBeTruthy();
  }

  it.each(DIALOGS)('%s: 쓴 것을 둔 채 저장만 막는다', async (_name, dialog) => {
    await stopIn(dialog, 'takenOver');
  });

  it.each(DIALOGS)(
    '%s: 다른 곳에서 바뀐 상품은 창을 닫은 뒤에 다시 연다',
    async (_name, dialog) => {
      await stopIn(dialog, 'contentChanged');
      expect(reload).not.toHaveBeenCalled();

      dialog.close();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  );

  it('쓰던 상세설명을 닫은 뒤에 다시 연다', () => {
    const loaded = loadedFixture();
    const { rerender } = mount(loaded);
    act(() => mockReport.description?.('unsaved'));
    mockBlock = 'contentChanged';
    mockContentChange = 'edited';
    rerender(<ProductEditor loaded={loaded} onReopen={reload} />);

    expect(reload).not.toHaveBeenCalled();

    act(() => mockReport.description?.('settled'));

    expect(reload).toHaveBeenCalledTimes(1);
  });

  describe('저장을 누른 상세설명은', () => {
    const TEXT = '새로 쓴 긴 설명';
    const writeText = jest.fn();

    beforeEach(() => {
      mockUsesRealDescription = true;
      writeText.mockReset().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });
    });

    function saveThenChange(
      text: string,
      isClosedFirst = false,
      info: Record<string, string> = {}
    ) {
      const loaded = loadedFixture();
      const { rerender } = mount(loaded);
      fireEvent.click(screen.getByRole('button', { name: '편집' }));
      fireEvent.change(
        screen.getByPlaceholderText('Markdown으로 상품 상세설명을 작성하세요.'),
        { target: { value: text } }
      );
      Object.entries(info).forEach(([label, value]) =>
        fireEvent.change(
          within(screen.getByRole('dialog')).getByLabelText(label),
          { target: { value } }
        )
      );
      fireEvent.click(screen.getByRole('button', { name: '저장' }));

      if (isClosedFirst) {
        close();
      }

      mockBlock = 'contentChanged';
      mockContentChange = 'edited';
      rerender(<ProductEditor loaded={loaded} onReopen={reload} />);
    }

    function close() {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    }

    async function copyFromNotice() {
      const options = jest.mocked(toast.error).mock.lastCall?.[1];
      const action = options?.action;

      if (!action || typeof action !== 'object' || !('onClick' in action)) {
        throw new Error('no copy button');
      }

      render(<button onClick={action.onClick}>{action.label}</button>);
      await act(async () => {
        fireEvent.click(screen.getByText('쓴 내용 복사'));
      });
    }

    it('창을 닫을 때까지 그대로 보이고, 닫으면 복사할 수 있게 알리며 다시 연다', async () => {
      saveThenChange(TEXT);

      expect(reload).not.toHaveBeenCalled();
      expect(screen.getByDisplayValue(TEXT)).toBeTruthy();

      close();

      expect(reload).toHaveBeenCalledTimes(1);
      await copyFromNotice();
      expect(writeText).toHaveBeenCalledWith(TEXT);
    });

    it('창을 닫은 뒤에 바뀐 것을 알아도 복사할 수 있게 알린다', async () => {
      saveThenChange(TEXT, true);

      expect(reload).toHaveBeenCalledTimes(1);
      await copyFromNotice();
      expect(writeText).toHaveBeenCalledWith(TEXT);
    });

    it('상품정보만 썼어도 쓴 칸을 이름과 함께 복사할 수 있게 알린다', async () => {
      saveThenChange('설명', true, { 브랜드: '새 브랜드', 용량: '50ml' });

      expect(reload).toHaveBeenCalledTimes(1);
      await copyFromNotice();
      expect(writeText).toHaveBeenCalledWith('브랜드: 새 브랜드\n용량: 50ml');
    });

    it('상품정보와 설명을 같이 썼으면 둘 다 복사한다', async () => {
      saveThenChange(TEXT, true, { 용량: '50ml' });

      await copyFromNotice();
      expect(writeText).toHaveBeenCalledWith(`용량: 50ml\n\n${TEXT}`);
    });

    it('고친 것이 없으면 복사할 것이 없다', () => {
      saveThenChange('설명', true);

      expect(
        jest.mocked(toast.error).mock.lastCall?.[1]?.action
      ).toBeUndefined();
    });
  });

  it('상세설명에는 왜 저장할 수 없는지 알린다', () => {
    mockBlock = 'takenOver';
    mount();

    expect(
      screen.getByText(`상세설명 ${BLOCK_REASONS.takenOver}`)
    ).toBeTruthy();
  });
});

describe('드래프트 지우기', () => {
  const OWNER_CHANGED =
    '그 사이 작성하는 직원이 바뀌어서 지우지 않았어요. 상품을 다시 열어 주세요.';

  function storeOwner(draftOwnerId: string | null) {
    jest.spyOn(products.versions, 'listByMaster').mockResolvedValue([
      {
        id: 'ver-1',
        masterId: 'm-1',
        version: 1,
        status: 'draft',
        name: '젤 네일',
        parentVersionId: null,
        children: [],
        createdAt: '',
        updatedAt: '',
        draftOwnerId,
      },
    ]);
  }

  async function remove() {
    fireEvent.click(screen.getByRole('button', { name: '드래프트 지우기' }));
    const dialog = await screen.findByRole('alertdialog');
    const text = dialog.textContent;
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '지우기' }));
    });

    return text;
  }

  const mountOthers = () =>
    mount(
      loadedFixture({ version: versionFixture({ draftOwnerId: 'staff-1' }) })
    );

  it('준비를 마친 내 드래프트를 지운다', async () => {
    storeOwner('me');
    mount();
    await remove();

    expect(mockPrepare).toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith({
      masterId: 'm-1',
      versionId: 'ver-1',
    });
  });

  it('다른 저장만 실패했으면 지운다', async () => {
    storeOwner('me');
    mockFlush.mockRejectedValue(new Error('timeout'));
    mount();
    await remove();

    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('준비하지 못했으면 지우지 않고 이유를 알린다', async () => {
    storeOwner('me');
    mockPrepare.mockRejectedValue(new Error('timeout'));
    mount();
    await remove();

    expect(mockDelete).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      '드래프트를 준비하지 못해서 지우지 않았어요. 다시 눌러 주세요.'
    );
  });

  it.each(['contentChanged', 'takenOver'] as const)(
    '준비하다가 %s 을 알았으면 지우지 않고 그 이유를 알린다',
    async (block) => {
      storeOwner('me');
      mount();
      mockPrepare.mockImplementation(async () => {
        mockBlock = block;

        throw new Error('not ready');
      });
      await remove();

      expect(mockDelete).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(BLOCK_REASONS[block]);
    }
  );

  it('그 사이 다른 직원이 이어받은 내 드래프트는 지우지 않는다', async () => {
    storeOwner('staff-1');
    mount();
    await remove();

    expect(mockDelete).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(OWNER_CHANGED);
  });

  it('다른 직원의 드래프트는 누구 것인지 묻고, 이어받지 않은 채 지운다', async () => {
    storeOwner('staff-1');
    mountOthers();
    const text = await remove();

    expect(text).toMatch(/김직원 님이 쓴 내용이 모두 사라져요/);
    expect(mockPrepare).not.toHaveBeenCalled();
    expect(mockTakeOver).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledWith({
      masterId: 'm-1',
      versionId: 'ver-1',
    });
  });

  async function openRemoval() {
    fireEvent.click(screen.getByRole('button', { name: '드래프트 지우기' }));
    const dialog = await screen.findByRole('alertdialog');

    return {
      dialog,
      button: within(dialog).getByRole('button', { name: '지우기' }),
    };
  }

  it('누구 것인지 찾는 동안에는 지우지 못하게 한다', async () => {
    storeOwner('staff-1');
    mockStaffNames = {
      isError: false,
      isFetching: true,
      refetch: mockRefetchNames,
    };
    mountOthers();
    const { dialog, button } = await openRemoval();

    expect(dialog.textContent).toMatch(/누가 쓴 드래프트인지 찾고 있어요/);
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('누구 것인지 찾지 못했으면 지우지 못하게 하고 다시 찾게 한다', async () => {
    storeOwner('staff-1');
    mockStaffNames = {
      isError: true,
      isFetching: false,
      refetch: mockRefetchNames,
    };
    mountOthers();
    const { dialog, button } = await openRemoval();

    expect(dialog.textContent).toMatch(
      /누가 쓴 드래프트인지 확인하지 못했어요/
    );
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    expect(mockRefetchNames).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('찾아봤는데 없는 직원이면 그렇다고 알리고 지우게 한다', async () => {
    storeOwner('staff-1');
    mockStaffNames.data = new Map();
    mountOthers();
    const text = await remove();

    expect(text).toMatch(/쓰던 직원을 더는 찾을 수 없어요/);
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('물어본 직원의 것이 아니게 된 드래프트는 지우지 않는다', async () => {
    storeOwner('staff-2');
    mountOthers();
    await remove();

    expect(mockDelete).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(OWNER_CHANGED);
  });

  it('내가 누구인지 아직 모르면 다른 직원의 것이라며 지우게 하지 않는다', () => {
    mockMe = undefined;
    mountOthers();

    expect(
      screen.queryByRole('button', { name: '드래프트 지우기' })
    ).toBeNull();
  });
});

describe('다른 탭에서 고치고 있으면', () => {
  it('볼 수만 있게 열고 이유와 다시 시도를 보여 준다', async () => {
    putSeed('ver-1', { name: '고른 이름', skus: [], values: [] });
    render(
      <ProductEditor
        loaded={loadedFixture()}
        isOpenElsewhere
        onReopen={reload}
      />
    );

    expect(
      screen.getByText('다른 탭에서 이 상품을 고치고 있어요.')
    ).toBeTruthy();
    expect(screen.getByLabelText(/^상품명/)).toHaveProperty('readOnly', true);
    expect(screen.queryByLabelText('값1 판매가')).toBeNull();
    expect(screen.queryByRole('button', { name: '판매 시작' })).toBeNull();
    expect(mockGetForm().basics.name).toBe('젤 네일');
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(takeSeed('ver-1')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(reload.mock.calls).toEqual([['ver-1']]);
  });

  it('다른 직원의 드래프트여도 이어받기 대신 다른 탭부터 알린다', () => {
    render(
      <ProductEditor
        loaded={loadedFixture({
          version: versionFixture({ draftOwnerId: 'staff-1' }),
        })}
        isOpenElsewhere
        onReopen={reload}
      />
    );

    expect(
      screen.getByText('다른 탭에서 이 상품을 고치고 있어요.')
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: '이어서 작성하기' })
    ).toBeNull();
  });
});

describe('다른 사람의 드래프트', () => {
  it('이어서 작성하기를 누르면 묻고, 본 작성자를 보내 이어받은 뒤 다시 불러온다', async () => {
    const onReopen = jest.fn();
    mockTakeOver.mockResolvedValue({ id: 'ver-1', draftOwnerId: 'me' });
    render(
      <ProductEditor
        loaded={loadedFixture({
          version: versionFixture({ draftOwnerId: 'staff-1' }),
        })}
        onReopen={onReopen}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '이어서 작성하기' }));
    const dialog = await screen.findByRole('alertdialog');

    expect(
      within(dialog).getByText(
        '다른 직원이 작성하던 상품입니다. 이어서 작성할까요?'
      )
    ).toBeTruthy();
    expect(dialog.textContent).toMatch(/그 직원은 볼 수만 있어요/);
    expect(mockTakeOver).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: '이어서 작성하기' })
      );
    });

    expect(mockTakeOver).toHaveBeenCalledWith({
      masterId: 'm-1',
      versionId: 'ver-1',
      expectedOwnerId: 'staff-1',
    });
    expect(onReopen).toHaveBeenCalledWith('ver-1');
  });

  it('그사이 다른 직원이 이어받아 거절되면 서버 문구를 보여 주고 다시 불러오지 않는다', async () => {
    const onReopen = jest.fn();
    mockTakeOver.mockRejectedValue({
      response: {
        status: 409,
        data: {
          message:
            '그사이 다른 직원이 이어받았습니다. 다시 열어 확인해 주세요.',
        },
      },
    });
    render(
      <ProductEditor
        loaded={loadedFixture({
          version: versionFixture({ draftOwnerId: 'staff-1' }),
        })}
        onReopen={onReopen}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '이어서 작성하기' }));
    const dialog = await screen.findByRole('alertdialog');
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: '이어서 작성하기' })
      );
    });

    expect(
      await within(dialog).findByText(/그사이 다른 직원이 이어받았습니다/)
    ).toBeTruthy();
    expect(onReopen).not.toHaveBeenCalled();
  });

  it('내 드래프트에는 이어서 작성하기가 없다', () => {
    mount(loadedFixture({ version: versionFixture({ draftOwnerId: 'me' }) }));

    expect(
      screen.queryByRole('button', { name: '이어서 작성하기' })
    ).toBeNull();
  });

  it('이름을 알려 주고 볼 수만 있게 연다', () => {
    mount(
      loadedFixture({ version: versionFixture({ draftOwnerId: 'staff-1' }) })
    );

    expect(screen.getByText('다른 직원이 작성하던 상품입니다')).toBeTruthy();
    expect(screen.getByText(/김직원 님이 작성하고 있었어요/)).toBeTruthy();
    expect(screen.getByLabelText(/^상품명/)).toHaveProperty('readOnly', true);
    expect(screen.queryByRole('button', { name: '판매 시작' })).toBeNull();
    expect(screen.queryByLabelText('값1 판매가')).toBeNull();
    expect(screen.queryByLabelText('값1 판매 방식')).toBeNull();
  });

  it('쓰는 동안 가격 규칙이 바뀌면 판매가 칸을 닫고 쓴 값은 저장하지 못했다고 알린다', () => {
    const loaded = loadedFixture();
    const [rule] = loaded.rules?.basePriceRules ?? [];
    mockHeld = ['prices'];
    mockRules = {
      basePriceRules: [
        {
          ...rule,
          scopeType: 'all_variants',
          operationType: 'offset',
          operationValue: 3000,
        },
      ],
      membershipPriceRules: [],
    };
    mount(loaded);

    expect(screen.queryByLabelText('값1 판매가')).toBeNull();
    expect(screen.getByLabelText('값1 가격 규칙에서 고치기')).toBeTruthy();
    expect(screen.getAllByText('3,000원')).toHaveLength(4);
    expect(screen.getByText('저장하지 못한 판매가 1,000원')).toBeTruthy();
    expect(screen.getByText(/쓴 판매가를 저장하지 못했어요/)).toBeTruthy();
  });

  it('지우고 저장하지 못한 판매가도 저장하지 못했다고 알린다', () => {
    const loaded = loadedFixture();
    const [rule] = loaded.rules?.basePriceRules ?? [];
    mockRules = {
      basePriceRules: [
        { ...rule, scopeType: 'all_variants', operationType: 'offset' },
      ],
      membershipPriceRules: [],
    };
    mount(loaded);
    act(() =>
      mockUpdateForm((form) => ({
        ...form,
        rows: form.rows.map((row, index) => ({
          ...row,
          price: index === 0 ? 0 : null,
          membershipPrice: index === 0 ? 900 : null,
        })),
      }))
    );

    expect(
      screen.getByText('저장하지 못한 판매가 지움, 멤버십가 900원')
    ).toBeTruthy();
    expect(screen.getAllByText(/^저장하지 못한 판매가/)).toHaveLength(1);
  });

  it('가격 규칙으로 정한 판매가와 멤버십가를 저장된 규칙대로 보여 준다', () => {
    const loaded = loadedFixture();
    const [rule] = loaded.rules?.basePriceRules ?? [];
    rule.operationType = 'offset';
    mockRules = {
      basePriceRules: [
        { ...rule, scopeType: 'all_variants', operationValue: 3000 },
      ],
      membershipPriceRules: [
        {
          ...rule,
          layer: 'membership_price',
          scopeType: 'all_variants',
          operationType: 'scale',
          operationValue: -100,
        },
      ],
    };
    mount(loaded);

    expect(screen.getAllByText('3,000원')).toHaveLength(2);
    expect(screen.getAllByText('2,700원')).toHaveLength(2);
    expect(mockGetForm().rows.map((row) => row.price)).toEqual([null, null]);
  });

  it('가격 규칙이 있어도 규칙 화면으로 보내지 않는다', () => {
    const loaded = loadedFixture({
      version: versionFixture({ draftOwnerId: 'staff-1' }),
    });
    loaded.rules?.basePriceRules.forEach((rule) => {
      rule.operationType = 'scale';
    });
    mount(loaded);

    expect(screen.queryByText('가격 규칙에서 고치기')).toBeNull();
    expect(screen.getAllByText('가격 규칙으로 정해요').length).toBeGreaterThan(
      0
    );
  });

  it('내 드래프트는 그대로 고친다', () => {
    mount(loadedFixture({ version: versionFixture({ draftOwnerId: 'me' }) }));

    expect(screen.getByLabelText('값1 판매가')).toBeTruthy();
    expect(screen.getByRole('button', { name: '판매 시작' })).toBeTruthy();
  });
});
