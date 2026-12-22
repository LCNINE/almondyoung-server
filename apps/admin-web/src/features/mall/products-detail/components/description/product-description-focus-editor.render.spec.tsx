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
let mockGenerate: () => Promise<boolean>;

jest.mock('./ai-draft-button', () => ({
  MAX_AI_DRAFT_IMAGES: 30,
  AiDraftButton: ({
    onGenerated,
  }: {
    onGenerated: (
      markdown: string,
      suggestion: { productInfo: object }
    ) => Promise<boolean>;
  }) => {
    mockGenerate = () => onGenerated('AI 초안', { productInfo: {} });

    return (
      <button onClick={() => void mockGenerate().then(mockApplied)}>
        초안 만들기
      </button>
    );
  },
}));
jest.mock('./ai-prompt-dialog', () => ({ AiPromptDialog: () => null }));
jest.mock('./ai-prompt-select', () => ({
  BUILTIN_PRESET_VALUE: 'builtin',
  AiPromptSelect: () => null,
}));
jest.mock('./use-ai-prompt-presets', () => ({
  SELECTED_PRESET_STORAGE_KEY: 'preset',
  useAiPromptPresets: () => ({ presets: [], refresh: jest.fn() }),
}));
jest.mock('./markdown-image-upload-button', () => ({
  MarkdownImageUploadButton: () => null,
}));
jest.mock('./product-description-markdown', () => ({
  ProductDescriptionMarkdown: () => null,
}));
jest.mock('./product-info-fields', () => ({ ProductInfoFields: () => null }));

const onOpenChange = jest.fn();
const onWorkChange = jest.fn();
const PLACEHOLDER = 'Markdown으로 상품 상세설명을 작성하세요.';

function mount(initialValue = '설명') {
  return render(
    <ProductDescriptionFocusEditor
      open
      onOpenChange={onOpenChange}
      initialValue={initialValue}
      initialInfo={{ brand: '', productInfo: {} }}
      onSave={jest.fn()}
      pending={false}
      onWorkChange={onWorkChange}
    />
  );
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
