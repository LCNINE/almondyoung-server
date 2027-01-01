/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { toast } from 'sonner';
import { ProductDescriptionFocusEditor } from './product-description-focus-editor';

const mockUpload = jest.fn<Promise<{ id: string }>, []>();

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ can: () => false }),
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID: 'description',
  uploadFileToFileService: () => mockUpload(),
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('./ai-draft-button', () => ({
  MAX_AI_DRAFT_IMAGES: 30,
  AiDraftButton: () => null,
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
jest.mock('./product-description-preview', () => ({
  ProductDescriptionPreview: () => null,
}));
jest.mock('./product-info-fields', () => ({ ProductInfoFields: () => null }));

const onOpenChange = jest.fn();
const onWorkChange = jest.fn();
const PLACEHOLDER = 'Markdown으로 상품 상세설명을 작성하세요.';
let finish: () => void;
let fail: () => void;

const editor = (open = true) => (
  <ProductDescriptionFocusEditor
    open={open}
    onOpenChange={onOpenChange}
    initialValue="설명"
    initialInfo={{ brand: '', productInfo: {} }}
    initialLayout={null}
    onSave={jest.fn()}
    pending={false}
    onWorkChange={onWorkChange}
  />
);

function upload() {
  const input = document.querySelector('input[type=file]');

  if (!input) {
    throw new Error('파일 입력이 없다');
  }

  fireEvent.change(input, { target: { files: [new File(['x'], 'f0')] } });
}

const written = () => screen.getByPlaceholderText(PLACEHOLDER);

beforeEach(() => {
  jest.clearAllMocks();
  mockUpload.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        finish = () => resolve({ id: 'file-1' });
        fail = () => reject(new Error('fail'));
      })
  );
});

afterEach(cleanup);

it('사진을 올리는 동안은 끝나지 않은 일로 알리고, 다 올리면 글에 넣는다', async () => {
  render(editor());
  upload();

  await waitFor(() => expect(onWorkChange).toHaveBeenLastCalledWith('unsaved'));
  await act(async () => finish());

  expect(written()).toHaveProperty('value', expect.stringContaining('file-1'));
});

it('올리지 못하면 끝난 일로 알린다', async () => {
  render(editor());
  upload();
  await waitFor(() => expect(onWorkChange).toHaveBeenLastCalledWith('unsaved'));
  await act(async () => fail());

  expect(onWorkChange).toHaveBeenLastCalledWith('settled');
});

it('사진을 올리는 동안 닫으면 묻는다', async () => {
  render(editor());
  upload();
  await screen.findByText('업로드 중...');
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

  expect(screen.getByText('사진을 올리고 있어요')).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('닫은 뒤에 끝난 사진은 다시 연 편집에 넣지 않는다', async () => {
  const { rerender } = render(editor());
  upload();
  await screen.findByText('업로드 중...');
  rerender(editor(false));
  rerender(editor());
  await act(async () => finish());

  expect(written()).toHaveProperty('value', '설명');
  expect(screen.getByText('이미지')).toBeTruthy();
  expect(toast.success).not.toHaveBeenCalled();
  expect(onWorkChange).toHaveBeenLastCalledWith('settled');
});
