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

const mockShrink = jest.fn<Promise<File>, [File]>();
const mockUpload = jest.fn<Promise<{ id: string }>, []>();

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ can: () => true }),
}));
jest.mock('./shrink-image', () => ({
  shrinkImageForAi: (file: File) => mockShrink(file),
}));
jest.mock('./read-photo-prints', () => ({
  readPhotoPrints: () => Promise.resolve([]),
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID: 'description',
  uploadFileToFileService: () => mockUpload(),
}));
jest.mock('sonner', () => ({
  toast: { loading: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));
jest.mock('./ai-prompt-dialog', () => ({ AiPromptDialog: () => null }));
jest.mock('./ai-prompt-select', () => ({
  BUILTIN_PRESET_VALUE: 'builtin',
  AiPromptSelect: () => null,
}));
jest.mock('./use-ai-prompt-presets', () => ({
  SELECTED_PRESET_STORAGE_KEY: 'preset',
  useAiPromptPresets: () => ({
    presets: [],
    isLoaded: true,
    refresh: jest.fn(),
  }),
}));
jest.mock('./markdown-image-upload-button', () => ({
  MarkdownImageUploadButton: () => null,
}));
jest.mock('./product-description-preview', () => ({
  ProductDescriptionPreview: () => null,
}));
jest.mock('./product-info-fields', () => ({ ProductInfoFields: () => null }));

function editor(open: boolean) {
  return (
    <ProductDescriptionFocusEditor
      open={open}
      onOpenChange={jest.fn()}
      initialValue=""
      initialInfo={{ brand: '', productInfo: {} }}
      initialLayout={null}
      onSave={jest.fn()}
      pending={false}
    />
  );
}

function animateClosing() {
  const original = window.getComputedStyle.bind(window);

  jest.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const styles = original(element);

    Object.defineProperty(styles, 'animationName', {
      configurable: true,
      get: () => element.getAttribute('data-state') ?? 'none',
    });

    return styles;
  });
}

function fileInput(): HTMLInputElement {
  const input = document.querySelector('input');

  if (!input) {
    throw new Error('파일 입력이 없다');
  }

  return input;
}

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('닫히는 움직임이 끝나기 전에 사진을 다 줄여도 올리지 않는다', async () => {
  let shrunk: (file: File) => void = () => undefined;
  mockShrink.mockImplementation(
    () =>
      new Promise((resolve) => {
        shrunk = resolve;
      })
  );
  animateClosing();

  const { rerender } = render(editor(true));
  const file = new File(['x'], 'f0');
  fireEvent.change(fileInput(), { target: { files: [file] } });
  await waitFor(() => expect(mockShrink).toHaveBeenCalled());
  rerender(editor(false));

  expect(screen.getByText('상품 상세설명 편집')).toBeTruthy();

  await act(async () => {
    shrunk(file);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(screen.getByText('상품 상세설명 편집')).toBeTruthy();
  expect(mockUpload).not.toHaveBeenCalled();
});
