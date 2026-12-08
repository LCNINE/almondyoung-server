/** @jest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { uploadFileToFileService } from '@/lib/api/domains/files/upload.client';
import { extractInteriorSite } from '@/lib/api/domains/products/interior-tours.client';
import { SiteField } from './index';

jest.mock('@/lib/api/domains/files/upload.client', () => ({
  INTERIOR_TOUR_SITE_CONTEXT_ID: 'interior-tour-site',
  uploadFileToFileService: jest.fn(),
}));
jest.mock('@/lib/api/domains/products/interior-tours.client', () => ({
  extractInteriorSite: jest.fn(),
}));

const upload = uploadFileToFileService as jest.Mock;
const extract = extractInteriorSite as jest.Mock;

function pick(file: File) {
  const input = document.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
}

function zip(name = 'site.zip') {
  return new File(['x'], name, { type: 'application/zip' });
}

afterEach(() => {
  cleanup();
  jest.resetAllMocks();
});

describe('SiteField', () => {
  it('빈 칸이면 고르라는 문구를 보여 준다', () => {
    render(
      <SiteField value={null} onChange={jest.fn()} onBusyChange={jest.fn()} />
    );

    expect(screen.getByText('투어 사이트 (zip, 최대 100MB)')).toBeTruthy();
    expect(screen.getByText('zip 파일을 눌러서 고르세요')).toBeTruthy();
  });

  it('zip 이 아니면 올리지 않고 안내한다', () => {
    render(
      <SiteField value={null} onChange={jest.fn()} onBusyChange={jest.fn()} />
    );

    pick(new File(['x'], 'model.glb'));

    expect(screen.getByText('zip 파일만 올릴 수 있습니다.')).toBeTruthy();
    expect(upload).not.toHaveBeenCalled();
  });

  it('100MB 넘으면 올리지 않고 안내한다', () => {
    render(
      <SiteField value={null} onChange={jest.fn()} onBusyChange={jest.fn()} />
    );
    const file = zip();
    Object.defineProperty(file, 'size', { value: 104857601 });

    pick(file);

    expect(screen.getByText('100MB 이하만 올릴 수 있습니다.')).toBeTruthy();
    expect(upload).not.toHaveBeenCalled();
  });

  it('올린 뒤 풀어서 값을 넘긴다', async () => {
    const onChange = jest.fn();
    let finish: (v: unknown) => void = () => undefined;
    upload.mockResolvedValue({ id: 'file-1' });
    extract.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(
      <SiteField value={null} onChange={onChange} onBusyChange={jest.fn()} />
    );

    pick(zip());

    await screen.findByText('푸는 중…');
    expect(upload).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({
        contextId: 'interior-tour-site',
        isPublic: true,
        compress: false,
      })
    );

    finish({
      siteUrl: 'https://cdn.example/s/index.html',
      fileName: 'site.zip',
      sizeBytes: 1,
    });

    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(extract).toHaveBeenCalledWith('file-1');
    expect(onChange).toHaveBeenCalledWith({
      url: 'https://cdn.example/s/index.html',
      fileName: 'site.zip',
      sizeBytes: 1,
    });
  });

  it('풀기가 거절되면 서버 메시지를 보여 준다', async () => {
    const onChange = jest.fn();
    upload.mockResolvedValue({ id: 'file-1' });
    extract.mockRejectedValue(
      new Error('바깥 주소를 불러오는 코드가 있습니다: a.js')
    );
    render(
      <SiteField value={null} onChange={onChange} onBusyChange={jest.fn()} />
    );

    pick(zip());

    await screen.findByText('바깥 주소를 불러오는 코드가 있습니다: a.js');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('지우면 null 을 넘긴다', () => {
    const onChange = jest.fn();
    render(
      <SiteField
        value={{
          url: 'https://cdn.example/s/index.html',
          fileName: 'site.zip',
          sizeBytes: 1048576,
        }}
        onChange={onChange}
        onBusyChange={jest.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '지우기' }));

    expect(onChange).toHaveBeenCalledWith(null);
  });
});
