/** @jest-environment jsdom */

import {
  UploadRejectedError,
  uploadFileToFileService,
} from '@/lib/api/domains/files/upload.client';
import { cropImageToArea, loadImage } from '@/lib/utils/image-crop';
import {
  centerSquare,
  refuseFile,
  uploadOptionPhoto,
} from './option-photo-file';

jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_IMAGE_CONTEXT_ID: 'product-image',
  UploadRejectedError: class extends Error {},
  uploadFileToFileService: jest.fn(),
}));
jest.mock('@/lib/utils/image-crop', () => ({
  cropImageToArea: jest.fn(),
  loadImage: jest.fn(),
}));

const revoke = jest.fn();

beforeAll(() => {
  URL.createObjectURL = () => 'blob:1';
  URL.revokeObjectURL = revoke;
});

beforeEach(() => jest.clearAllMocks());

function fileOf(name: string, type: string, size = 1) {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: size });

  return file;
}

function imageOf(width: number, height: number) {
  const image = new Image();
  Object.defineProperty(image, 'naturalWidth', { value: width });
  Object.defineProperty(image, 'naturalHeight', { value: height });

  return image;
}

it.each([
  ['a.jpg', 'image/jpeg', 1, null],
  ['a.webp', 'image/webp', 1, null],
  ['a.HEIC', '', 1, 'HEIC 사진은 넣을 수 없어요. JPG로 바꿔 주세요.'],
  ['a.txt', 'text/plain', 1, '사진이 아니에요.'],
  ['폴더', '', 1, '사진이 아니에요.'],
  ['a.gif', 'image/gif', 1, 'JPG, PNG, WEBP 사진만 넣을 수 있어요.'],
  ['a.png', 'image/png', 51 * 1024 * 1024, '50MB보다 커서 넣을 수 없어요.'],
])('%s (%s)', (name, type, size, expected) => {
  expect(refuseFile(fileOf(name, type, size))).toBe(expected);
});

it('가운데를 기준으로 정사각형을 고른다', () => {
  expect(centerSquare(3000, 2001)).toEqual({
    x: 499,
    y: 0,
    width: 2001,
    height: 2001,
  });
  expect(centerSquare(800, 1200)).toEqual({
    x: 0,
    y: 200,
    width: 800,
    height: 800,
  });
});

it('최대 1000px 로 잘라 상품 사진으로 올린다', async () => {
  const file = fileOf('a.jpg', 'image/jpeg');
  const cropped = fileOf('b.jpg', 'image/jpeg');
  jest.mocked(loadImage).mockResolvedValue(imageOf(3000, 2000));
  jest.mocked(cropImageToArea).mockResolvedValue(cropped);
  jest.mocked(uploadFileToFileService).mockResolvedValue({
    id: 'f1',
    url: '',
    fileName: 'b.jpg',
    size: 1,
    status: 'active',
    isPublic: true,
  });

  expect(await uploadOptionPhoto(file, uploadFileToFileService)).toBe('f1');
  expect(cropImageToArea).toHaveBeenCalledWith(
    file,
    { x: 500, y: 0, width: 2000, height: 2000 },
    { maxSide: 1000, background: '#ffffff', isStrict: true }
  );
  expect(uploadFileToFileService).toHaveBeenCalledWith(cropped, {
    contextId: 'product-image',
    isPublic: true,
  });
  expect(revoke).toHaveBeenCalledWith('blob:1');
});

it('열 수 없는 사진은 올리지 않고, 올리다 거절되면 오류를 넘긴다', async () => {
  const file = fileOf('a.jpg', 'image/jpeg');
  jest.mocked(loadImage).mockRejectedValueOnce(new Error('broken'));

  expect(await uploadOptionPhoto(file, uploadFileToFileService)).toBeNull();
  expect(uploadFileToFileService).not.toHaveBeenCalled();

  jest.mocked(loadImage).mockResolvedValue(imageOf(10, 10));
  jest.mocked(cropImageToArea).mockResolvedValue(file);
  jest
    .mocked(uploadFileToFileService)
    .mockRejectedValue(new UploadRejectedError('too large'));

  await expect(
    uploadOptionPhoto(file, uploadFileToFileService)
  ).rejects.toThrow('too large');
});
