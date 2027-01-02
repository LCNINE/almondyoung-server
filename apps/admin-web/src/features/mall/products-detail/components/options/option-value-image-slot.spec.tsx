/** @jest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { uploadFileToFileService } from '@/lib/api/domains/files/upload.client';
import { OptionPhotoCropDialog } from './option-photo-crop-dialog';
import { OptionValueImageSlot } from './option-value-image-slot';

jest.mock('react-easy-crop', () => ({
  __esModule: true,
  default: ({ objectFit }: { objectFit: string }) => (
    <div data-testid="cropper" data-object-fit={objectFit} />
  ),
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_IMAGE_CONTEXT_ID: 'product-image',
  uploadFileToFileService: jest.fn(),
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string | null) => (id ? `/files/${id}` : null),
}));

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  URL.createObjectURL = jest.fn(() => 'blob:test');
  URL.revokeObjectURL = jest.fn();
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
});

function pickFile(container: HTMLElement) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(['x'], 'a.png', { type: 'image/png' });
  fireEvent.change(input, { target: { files: [file] } });
}

function setup() {
  const onChange = jest.fn();
  const onUploadingChange = jest.fn();
  const { container, unmount } = render(
    <OptionValueImageSlot
      value={null}
      onChange={onChange}
      label="빨강"
      onUploadingChange={onUploadingChange}
    />
  );

  return { container, unmount, onChange, onUploadingChange };
}

describe('OptionValueImageSlot', () => {
  it('파일을 고르면 바로 올리지 않고 자르기 창을 연다', () => {
    const { container, onUploadingChange } = setup();

    pickFile(container);

    expect(screen.getByText('사진 자르기')).toBeTruthy();
    expect(uploadFileToFileService).not.toHaveBeenCalled();
    expect(onUploadingChange).toHaveBeenCalledWith(true);
  });

  it('취소하면 창이 닫히고 onChange 는 불리지 않는다', () => {
    const { container, onChange, onUploadingChange } = setup();
    pickFile(container);

    fireEvent.click(screen.getByText('취소'));

    expect(screen.queryByText('사진 자르기')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
  });

  it('창이 열린 채 칸이 사라져도 잠금을 한 번만 푼다', () => {
    const { container, unmount, onUploadingChange } = setup();
    pickFile(container);

    unmount();

    expect(onUploadingChange.mock.calls).toEqual([[true], [false]]);
  });

  it('정상적으로 닫으면 잠금을 한 번만 푼다', () => {
    const { container, unmount, onUploadingChange } = setup();
    pickFile(container);

    fireEvent.click(screen.getByText('취소'));
    unmount();

    expect(onUploadingChange.mock.calls).toEqual([[true], [false]]);
  });

  it('정사각 자르기는 사진 전체를 고를 수 있게 contain 으로 그린다', () => {
    const { container } = setup();

    pickFile(container);

    expect(
      screen.getByTestId('cropper').getAttribute('data-object-fit')
    ).toBe('contain');
  });
});

it('다른 사진은 고를 곳이 있을 때만 보인다', () => {
  const onPickOther = jest.fn();
  const file = new File(['x'], 'a.png', { type: 'image/png' });
  const props = { file, onClose: jest.fn(), onCropped: jest.fn() };
  const { rerender } = render(<OptionPhotoCropDialog {...props} />);

  expect(screen.queryByText('다른 사진')).toBeNull();

  rerender(<OptionPhotoCropDialog {...props} onPickOther={onPickOther} />);
  fireEvent.click(screen.getByText('다른 사진'));

  expect(onPickOther).toHaveBeenCalledTimes(1);
});
