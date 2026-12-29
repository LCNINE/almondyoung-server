/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { ProductDescriptionFocusEditor } from './product-description-focus-editor';

const mockApplied = jest.fn();
const mockCopy = jest.fn();
const onAddKeywords = jest.fn();
let mockGenerate: () => Promise<boolean>;
let mockCanAi = true;
let mockPresets: { presets: { id: string }[]; isLoaded: boolean };

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    can: (anyOf: string[]) => mockCanAi && anyOf.includes('ai.assistant.use'),
  }),
}));
jest.mock('./ai-draft-button', () => ({
  MAX_AI_DRAFT_IMAGES: 30,
  AiDraftButton: ({
    onGenerated,
    onBusyChange,
  }: {
    onBusyChange: (isBusy: boolean) => void;
    onGenerated: (
      markdown: string,
      suggestion: { productInfo: object },
      keywords: string[]
    ) => Promise<boolean>;
  }) => {
    mockGenerate = () =>
      onGenerated('AI 초안', { productInfo: {} }, ['브러쉬', '속눈썹']);

    return (
      <>
        <button onClick={() => void mockGenerate().then(mockApplied)}>
          초안 만들기
        </button>
        <button onClick={() => onBusyChange(true)}>사진 읽기</button>
        <button onClick={() => onBusyChange(false)}>사진 확인 끝</button>
      </>
    );
  },
}));
jest.mock('./ai-prompt-dialog', () => ({ AiPromptDialog: () => null }));
jest.mock('./ai-prompt-select', () => ({
  BUILTIN_PRESET_VALUE: 'builtin',
  AiPromptSelect: ({ value }: { value: string }) => <p>양식 {value}</p>,
}));
jest.mock('./use-ai-prompt-presets', () => ({
  SELECTED_PRESET_STORAGE_KEY: 'preset',
  useAiPromptPresets: () => ({ ...mockPresets, refresh: jest.fn() }),
}));
jest.mock('./markdown-image-upload-button', () => ({
  MarkdownImageUploadButton: () => null,
}));
jest.mock('./product-description-preview', () => ({
  ProductDescriptionPreview: () => null,
}));
jest.mock('./product-info-fields', () => ({ ProductInfoFields: () => null }));

const onOpenChange = jest.fn();
const onWorkChange = jest.fn();
const PLACEHOLDER = 'Markdown으로 상품 상세설명을 작성하세요.';

function mount(initialValue = '설명', searchKeywords?: string) {
  return render(
    <ProductDescriptionFocusEditor
      open
      onOpenChange={onOpenChange}
      initialValue={initialValue}
      initialInfo={{ brand: '', productInfo: {} }}
      initialLayout={null}
      onSave={jest.fn()}
      pending={false}
      onWorkChange={onWorkChange}
      searchKeywords={
        searchKeywords === undefined
          ? undefined
          : { text: searchKeywords, onAdd: onAddKeywords }
      }
    />
  );
}

function mountAlone() {
  return render(
    <ProductDescriptionFocusEditor
      open
      onOpenChange={onOpenChange}
      initialValue="설명"
      initialInfo={{ brand: '', productInfo: {} }}
      initialLayout={null}
      onSave={jest.fn()}
      pending={false}
    />
  );
}

function isTabHeld(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

function write(value: string) {
  fireEvent.change(screen.getByPlaceholderText(PLACEHOLDER), {
    target: { value },
  });
}

function written() {
  return screen.getByPlaceholderText(PLACEHOLDER);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCanAi = true;
  mockPresets = { presets: [], isLoaded: true };
  window.localStorage.clear();
  jest.spyOn(window, 'confirm').mockImplementation(() => {
    throw new Error('window.confirm must not be used');
  });
});

afterEach(cleanup);

it('저장하지 않은 글이 있는지 알려 준다', () => {
  mount();

  expect(onWorkChange).toHaveBeenLastCalledWith('settled');

  write('고친 설명');

  expect(onWorkChange).toHaveBeenLastCalledWith('unsaved');

  write('설명');

  expect(onWorkChange).toHaveBeenLastCalledWith('settled');
});

it('고친 글이 있을 때 닫으면 묻고, 취소하면 글이 남는다', () => {
  mount();
  write('고친 설명');
  fireEvent.click(screen.getByText('Close'));

  expect(onOpenChange).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('취소'));

  expect(onOpenChange).not.toHaveBeenCalled();
  expect(written()).toHaveProperty('value', '고친 설명');

  fireEvent.click(screen.getByText('Close'));
  fireEvent.click(screen.getByText('편집 닫기'));

  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('고친 것이 없으면 묻지 않고 닫는다', () => {
  mount();
  fireEvent.click(screen.getByText('Close'));

  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('AI 초안은 물어본 뒤에만 덮어쓴다', async () => {
  mount();
  fireEvent.click(screen.getByText('초안 만들기'));
  fireEvent.click(await screen.findByText('취소'));

  await waitFor(() => expect(mockApplied).toHaveBeenLastCalledWith(false));
  expect(written()).toHaveProperty('value', '설명');

  fireEvent.click(screen.getByText('초안 만들기'));
  fireEvent.click(await screen.findByText('덮어쓰기'));

  await waitFor(() => expect(mockApplied).toHaveBeenLastCalledWith(true));
  expect(written()).toHaveProperty('value', 'AI 초안');
});

it('묻는 동안 화면을 떠나면 취소로 끝낸다', async () => {
  const { unmount } = mount();
  fireEvent.click(screen.getByText('초안 만들기'));
  await screen.findByText('덮어쓰기');
  unmount();

  await waitFor(() => expect(mockApplied).toHaveBeenCalledWith(false));
});

it('화면을 떠난 뒤에 온 초안도 취소로 끝낸다', async () => {
  const { unmount } = mount();
  unmount();

  await expect(mockGenerate()).resolves.toBe(false);
});

it('쓴 글이 없으면 AI 초안을 바로 넣는다', async () => {
  mount('');
  await act(async () => {
    fireEvent.click(screen.getByText('초안 만들기'));
    await Promise.resolve();
  });

  expect(mockApplied).toHaveBeenCalledWith(true);
  expect(written()).toHaveProperty('value', 'AI 초안');
});

it('초안을 만드는 동안 닫으면 묻는다', () => {
  mount();
  fireEvent.click(screen.getByText('사진 읽기'));

  expect(onWorkChange).toHaveBeenLastCalledWith('unsaved');

  fireEvent.click(screen.getByText('Close'));

  expect(onOpenChange).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('편집 닫기'));

  expect(onOpenChange).toHaveBeenCalledWith(false);
});

async function generate() {
  await act(async () => {
    fireEvent.click(screen.getByText('초안 만들기'));
    await Promise.resolve();
  });
}

it('초안이 고른 검색 키워드는 누를 때만, 없는 것만 넣는다', async () => {
  mount('', '펌, 브러쉬');
  await generate();

  expect(screen.getByText('속눈썹')).toBeTruthy();
  expect(onAddKeywords).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('검색 키워드에 넣기'));

  expect(onAddKeywords).toHaveBeenCalledWith(['속눈썹']);
});

it('검색 키워드가 이미 다 있으면 넣으라고 하지 않는다', async () => {
  mount('', '속눈썹, 브러쉬');
  await generate();

  expect(screen.queryByText('검색 키워드에 넣기')).toBeNull();
});

it('검색 키워드 칸이 없는 화면에서는 복사하게 한다', async () => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mockCopy.mockResolvedValue(undefined) },
  });
  mount('');
  await generate();
  await act(async () => {
    fireEvent.click(screen.getByText('복사하기'));
    await Promise.resolve();
  });

  expect(mockCopy).toHaveBeenCalledWith('브러쉬, 속눈썹');
});

it('할 일을 알릴 곳이 없는 화면에서는 초안을 만드는 동안 탭을 닫을 때 묻는다', () => {
  const { unmount } = mountAlone();

  expect(isTabHeld()).toBe(false);

  fireEvent.click(screen.getByText('사진 읽기'));
  expect(isTabHeld()).toBe(true);

  fireEvent.click(screen.getByText('사진 확인 끝'));
  expect(isTabHeld()).toBe(false);

  fireEvent.click(screen.getByText('사진 읽기'));
  unmount();
  expect(isTabHeld()).toBe(false);
});

it('할 일을 알릴 곳이 있으면 탭 닫기는 그쪽에 맡긴다', () => {
  mount();
  fireEvent.click(screen.getByText('사진 읽기'));

  expect(isTabHeld()).toBe(false);
});

it('AI 를 쓸 권한이 없으면 사진을 고르게 하지 않고 글은 쓸 수 있다', () => {
  mockCanAi = false;
  mount();

  expect(screen.queryByText('초안 만들기')).toBeNull();
  expect(screen.queryByText(/사진을 고르면 AI 가 읽고/)).toBeNull();

  write('고친 설명');

  expect(onWorkChange).toHaveBeenLastCalledWith('unsaved');
});

it('초안을 만드는 동안 권한을 다시 읽지 못해도 만들던 것을 버리지 않는다', () => {
  const { rerender } = mount();
  fireEvent.click(screen.getByText('사진 읽기'));
  mockCanAi = false;
  rerender(
    <ProductDescriptionFocusEditor
      open
      onOpenChange={onOpenChange}
      initialValue="설명"
      initialInfo={{ brand: '', productInfo: {} }}
      initialLayout={null}
      onSave={jest.fn()}
      pending={false}
      onWorkChange={onWorkChange}
    />
  );

  expect(screen.getByText('초안 만들기')).toBeTruthy();
});

it('기억해 둔 양식은 목록을 읽은 뒤 없으면 기본 양식으로 돌린다', () => {
  window.localStorage.setItem('preset', 'p1');
  mockPresets = { presets: [], isLoaded: false };
  mount();
  expect(screen.getByText('양식 p1')).toBeTruthy();

  cleanup();
  mockPresets = { presets: [{ id: 'p1' }], isLoaded: true };
  mount();
  expect(screen.getByText('양식 p1')).toBeTruthy();

  cleanup();
  mockPresets = { presets: [], isLoaded: true };
  mount();
  expect(screen.getByText('양식 builtin')).toBeTruthy();
});
