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
import userEvent from '@testing-library/user-event';
import { createRef, useCallback, useState, type RefObject } from 'react';
import { toast } from 'sonner';
import {
  uploadFileToFileService,
  type FileUploadResponse,
} from '@/lib/api/domains/files/upload.client';
import { undoToast } from '../lib/undo-toast.fixture';
import {
  NO_OPTIONS,
  addGroup,
  addValues,
  removeGroup,
  removeValue,
  renameValue,
  type Options,
} from '../model/option-edits';
import { setPhoto } from '../model/option-photos';
import { OptionPhotos, type OptionPhotosHandle } from './option-photos';

const mockUnreadable = new Set<string>();
let mockFinishCrop: (id: string) => void;

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_IMAGE_CONTEXT_ID: 'product-image',
  isUploadRejection: (error: unknown) =>
    error instanceof Error && error.message === 'rejected',
  uploadFileToFileService: jest.fn(),
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string | null) => (id ? `/files/${id}` : null),
}));
jest.mock('@/lib/utils/image-crop', () => ({
  loadImage: async (url: string) => {
    if (mockUnreadable.has(url)) {
      throw new Error('이미지를 읽지 못했습니다.');
    }

    return { naturalWidth: 200, naturalHeight: 100 };
  },
  cropImageToArea: async (file: File) => file,
}));
jest.mock('@/components/common/image-gallery-field/crop-dialog', () => ({
  CropDialog: (props: {
    file?: File | null;
    fileId?: string | null;
    aspect: number;
    cropOptions: { maxSide?: number };
    onClose: () => void;
    onCropped: (id: string) => void;
    onPickOther?: () => void;
  }) => {
    mockFinishCrop = props.onCropped;

    return props.file || props.fileId ? (
      <div data-testid="crop">
        <p>
          {props.file?.name ?? props.fileId} {props.aspect}{' '}
          {props.cropOptions.maxSide}
        </p>
        <button
          onClick={() => {
            props.onCropped('cropped');
            props.onClose();
          }}
        >
          자르기
        </button>
        <button onClick={props.onPickOther}>다른 사진</button>
      </div>
    ) : null;
  },
}));

const TILE = 100;
const GRID_TOP = 200;
const GRID_HEIGHT = 120;
const upload = jest.mocked(uploadFileToFileService);
const work = jest.fn();
const revoked = jest.fn();
let current: Options;
let changeOptions: (change: (options: Options) => Options) => void;
let photos: RefObject<OptionPhotosHandle | null>;
let pending: Map<
  string,
  { resolve: (id: string) => void; reject: (error?: Error) => void }
>;
let gridScroll = 0;
let columns = 10;

class FakePointerEvent extends MouseEvent {
  readonly isPrimary: boolean;
  readonly pointerType: string;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.isPrimary = init.isPrimary ?? false;
    this.pointerType = init.pointerType ?? 'mouse';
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

beforeAll(() => {
  Object.defineProperty(window, 'PointerEvent', { value: FakePointerEvent });
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.getBoundingClientRect = function () {
    if (this.matches('[data-photo-grid]')) {
      return rect(0, GRID_TOP, 1000, GRID_HEIGHT);
    }

    if (this.matches('[data-photo-tray]')) {
      return rect(0, 0, 1000, 150);
    }

    if (this instanceof HTMLElement && this.style.position === 'fixed') {
      const [left, top, width, height] = [
        this.style.left,
        this.style.top,
        this.style.width,
        this.style.height,
      ].map(parseFloat);

      return rect(left, top, width, height);
    }

    const tile = this.closest('li');
    const list = tile?.parentElement;

    if (!tile || !list) {
      return rect(0, 0, 1000, 700);
    }

    const index = [...list.children].indexOf(tile);

    return list.matches('[data-photo-grid]')
      ? rect(
          (index % columns) * TILE,
          GRID_TOP -
            gridScroll -
            list.scrollTop +
            Math.floor(index / columns) * TILE,
          TILE - 10,
          TILE
        )
      : rect(index * TILE, 30, TILE - 10, TILE);
  };
  let count = 0;
  URL.createObjectURL = () => `blob:${(count += 1)}`;
  URL.revokeObjectURL = revoked;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockUnreadable.clear();
  gridScroll = 0;
  columns = 10;
  pending = new Map();
  upload.mockImplementation(
    (file) =>
      new Promise<FileUploadResponse>((resolve, reject) => {
        pending.set(file.name, {
          resolve: (id) =>
            resolve({
              id,
              url: `/files/public/${id}`,
              fileName: file.name,
              size: file.size,
              status: 'active',
              isPublic: true,
            }),
          reject: (error = new Error('presign failed (status: 500)')) =>
            reject(error),
        });
      })
  );
});

afterEach(cleanup);

function optionsOf(...groups: string[][]): Options {
  return groups.reduce<Options>((options, names) => {
    const next = addGroup(options);

    return addValues(next, next.groups[next.groups.length - 1].clientId, names);
  }, NO_OPTIONS);
}

function idOf(name: string): string {
  const value = current.groups
    .flatMap((group) => group.values)
    .find((item) => item.displayName === name);

  return value?.clientId ?? '';
}

function saved() {
  return Object.fromEntries(
    current.groups
      .flatMap((group) => group.values)
      .map((value) => [value.displayName, value.imageFileId])
  );
}

function withPhoto(options: Options, name: string, photoId: string): Options {
  current = options;

  return setPhoto(options, {
    valueId: idOf(name),
    before: null,
    after: photoId,
  });
}

function Harness({ initial }: { initial: Options }) {
  const [options, setOptions] = useState(initial);
  const [chosen, setChosen] = useState<string | null>(null);

  const change = useCallback((update: (options: Options) => Options) => {
    current = update(current);
    setOptions(current);
  }, []);
  changeOptions = (update) => act(() => change(update));

  return (
    <OptionPhotos
      ref={photos}
      productName="젤"
      groups={options.groups}
      chosenGroupId={chosen}
      onChange={change}
      onGroupChosen={setChosen}
      onWorkChange={work}
    />
  );
}

function mount(initial: Options) {
  current = initial;
  photos = createRef();

  return render(<Harness initial={initial} />);
}

function imageOf(name: string) {
  return new File(['x'], name, { type: 'image/jpeg' });
}

function choose(...files: (string | File)[]) {
  act(() => photos.current?.open());
  fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
    target: {
      files: files.map((file) =>
        typeof file === 'string' ? imageOf(file) : file
      ),
    },
  });
}

async function pickOne(name: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('옵션 사진 한 장'), {
      target: { files: [imageOf(name)] },
    });
  });
}

function slots() {
  return within(screen.getByRole('list', { name: '옵션' }))
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label'));
}

function tile(label: string) {
  return screen.getByRole('button', { name: label });
}

async function put(label: RegExp = /^사진 \d+장 (다시 )?넣기$/) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: label }));
  });
}

async function settle(name: string, id: string | null, error?: Error) {
  await waitFor(() => expect(pending.has(name)).toBe(true));
  await act(async () => {
    const request = pending.get(name);
    pending.delete(name);

    if (id) {
      request?.resolve(id);
    } else {
      request?.reject(error);
    }
  });
}

function wait() {
  return act(() => new Promise((resolve) => setTimeout(resolve, 60)));
}

async function drag(
  label: string,
  from: [number, number],
  to: [number, number],
  pointerType = 'mouse'
) {
  const at = ([clientX, clientY]: [number, number]) => ({
    clientX,
    clientY,
    pointerType,
    isPrimary: true,
    button: 0,
  });
  fireEvent.pointerDown(tile(label), at(from));
  fireEvent.pointerMove(document, at([from[0] + 11, from[1]]));
  await wait();
  fireEvent.pointerMove(document, at(to));
  await wait();
}

async function drop() {
  fireEvent.pointerUp(document);
  await wait();
}

async function press(code: string) {
  fireEvent.keyDown(document.activeElement ?? document, {
    key: code === 'Space' ? ' ' : code,
    code,
  });
  await wait();
}

function removeKind(index: number) {
  changeOptions((options) =>
    removeGroup(options, options.groups[index].clientId)
  );
}

describe('사진 고르기', () => {
  it('파일 이름으로 자리를 찾고, 사진 넣기를 누르기 전에는 올리지 않는다', async () => {
    mount(optionsOf(['001 누드핑크', '002 밀크화이트']));
    choose('1.jpg', '누드핑크.jpg', 'IMG_8819.jpg');

    expect(screen.getByText('3장 중 1장을 넣을 거예요')).toBeTruthy();
    expect(slots()).toEqual([
      '001 누드핑크, 1.jpg',
      '002 밀크화이트, 사진 없음',
    ]);
    expect(screen.getByText('아직 안 넣은 사진 2장')).toBeTruthy();

    fireEvent.click(screen.getByText('빈 옵션에 순서대로 넣기'));

    expect(slots()).toEqual([
      '001 누드핑크, 1.jpg',
      '002 밀크화이트, 누드핑크.jpg',
    ]);
    expect(work).toHaveBeenLastCalledWith('unsaved');

    await act(async () => undefined);

    expect(upload).not.toHaveBeenCalled();
  });

  it('옵션 종류가 둘이면 고른 종류의 값으로만 맞춘다', () => {
    mount(optionsOf(['빨강'], ['S', 'M']));
    act(() => photos.current?.open());
    fireEvent.change(screen.getByLabelText('어느 옵션에 넣을까요?'), {
      target: { value: current.groups[1].clientId },
    });
    fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
      target: { files: [imageOf('M.jpg'), imageOf('빨강.jpg')] },
    });

    expect(slots()).toEqual(['S, 사진 없음', 'M, M.jpg']);
    expect(screen.getByText('아직 안 넣은 사진 1장')).toBeTruthy();
  });

  it('넣을 수 없는 파일은 이유를 남기고 다른 사진은 막지 않는다', () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg', '나.jpg', new File(['x'], 'IMG_1.HEIC', { type: '' }));

    expect(
      screen.getByText('HEIC 사진은 넣을 수 없어요. JPG로 바꿔 주세요.')
    ).toBeTruthy();

    const image = tile('나, 나.jpg').querySelector('img');
    fireEvent.error(image ?? document);

    expect(screen.getByText('열 수 없는 사진이에요.')).toBeTruthy();
    expect(slots()).toEqual(['가, 가.jpg', '나, 사진 없음']);
    expect(screen.getByText('사진 1장 넣기')).toHaveProperty('disabled', false);
  });

  it('고르는 단계에서도 버튼은 스크롤되는 곳 밖에 있다', () => {
    mount(optionsOf(['가'], ['S']));
    act(() => photos.current?.open());
    const body = document.querySelector('[data-dialog-body]');

    expect(body?.className).toContain('min-h-0');
    expect(body?.className).toContain('overflow-y-auto');
    expect(body?.querySelector('[data-photo-drop]')).toBeTruthy();
    expect(body?.contains(screen.getByLabelText('어느 옵션에 넣을까요?'))).toBe(
      true
    );
    expect(body?.contains(screen.getByText('사진 고르기'))).toBe(false);
  });

  it('사진을 창에 끌어다 놓아도 된다', () => {
    mount(optionsOf(['가']));
    act(() => photos.current?.open());
    const zone = document.querySelector('[data-photo-drop]');
    fireEvent.drop(zone ?? document, {
      dataTransfer: { files: [imageOf('가.jpg')] },
    });

    expect(slots()).toEqual(['가, 가.jpg']);
  });

  it('고른 사진이 있으면 물어보고 닫고, 미리보기 주소를 지운다', () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg', '나.jpg');
    fireEvent.click(screen.getByText('취소'));

    expect(screen.getByText('고른 사진을 넣지 않고 닫을까요?')).toBeTruthy();

    fireEvent.click(screen.getByText('넣지 않고 닫기'));

    expect(revoked).toHaveBeenCalledTimes(2);
    expect(work).toHaveBeenLastCalledWith('settled');
    expect(saved()).toEqual({ 가: null, 나: null });
  });
});

describe('사진 옮기기', () => {
  it('사진을 누르고 옵션을 누르면 서로 자리를 바꾼다', () => {
    mount(optionsOf(['가', '나', '다']));
    choose('가.jpg', '나.jpg');
    fireEvent.click(tile('가, 가.jpg'));

    expect(screen.getByText('옮길 옵션을 눌러 주세요.')).toBeTruthy();

    fireEvent.click(tile('나, 나.jpg'));

    expect(slots()).toEqual(['가, 나.jpg', '나, 가.jpg', '다, 사진 없음']);
  });

  it('키보드만으로 옮기고 뺀다. Esc 는 고른 것만 푼다', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    tile('가, 가.jpg').focus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');

    expect(tile('가, 가.jpg').getAttribute('aria-pressed')).toBe('false');

    await user.keyboard('{Enter}');
    tile('나, 사진 없음').focus();
    await user.keyboard('{Enter}');

    expect(slots()).toEqual(['가, 사진 없음', '나, 가.jpg']);
    expect(document.activeElement).toBe(tile('나, 가.jpg'));

    await user.keyboard('{Enter}');
    screen.getByText('고른 사진 빼기').focus();
    await user.keyboard('{Enter}');

    expect(slots()).toEqual(['가, 사진 없음', '나, 사진 없음']);
    expect(document.activeElement).toBe(
      screen.getByRole('list', { name: '안 넣은 사진' })
    );
  });

  it('끌면 놓을 자리의 사진이 먼저 반대쪽으로 가고, 놓으면 바뀐다', async () => {
    mount(optionsOf(['가', '나', '다']));
    choose('가.jpg', '나.jpg');
    await drag('가, 가.jpg', [50, 250], [150, 250]);
    const displaced = document.querySelector<HTMLElement>(
      '[data-photo-displaced]'
    );

    expect(displaced?.style.left).toBe('100px');
    expect(displaced?.style.getPropertyValue('--shift-x')).toBe('-100px');
    expect(displaced?.style.getPropertyValue('--shift-y')).toBe('0px');

    await drop();

    expect(document.querySelector('[data-photo-displaced]')).toBeNull();
    expect(slots()).toEqual(['가, 나.jpg', '나, 가.jpg', '다, 사진 없음']);
  });

  it('안 넣은 사진을 끌어 오면 있던 사진은 스크롤 칸 밖에 그려져 잘리지 않는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg', 'IMG_1.jpg');
    await drag('IMG_1.jpg, IMG_1.jpg', [50, 80], [50, 250]);
    const displaced = document.querySelector<HTMLElement>(
      '[data-photo-displaced]'
    );

    expect(displaced?.closest('ul, [role="dialog"]')).toBeNull();
    expect(displaced?.style.top).toBe('200px');
    expect(displaced?.style.getPropertyValue('--shift-y')).toBe('-170px');

    await drop();

    expect(slots()).toEqual(['가, IMG_1.jpg', '나, 사진 없음']);
  });

  it('스페이스로 잡아 방향키로 옮기고 다시 스페이스로 놓는다', async () => {
    columns = 2;
    mount(optionsOf(['가', '나', '다', '라']));
    choose('가.jpg', '나.jpg');
    tile('가, 가.jpg').focus();
    await press('Space');
    await press('ArrowRight');
    await press('Space');

    expect(slots().slice(0, 2)).toEqual(['가, 나.jpg', '나, 가.jpg']);
    expect(document.activeElement).toBe(tile('나, 가.jpg'));

    await press('Space');
    await press('ArrowDown');
    await press('ArrowLeft');
    await press('Space');

    expect(slots()).toEqual([
      '가, 나.jpg',
      '나, 사진 없음',
      '다, 가.jpg',
      '라, 사진 없음',
    ]);

    await press('Space');
    await press('ArrowUp');
    await press('ArrowUp');
    await press('Space');

    expect(slots()[2]).toBe('다, 사진 없음');
    expect(document.activeElement).toBe(tile('가.jpg, 가.jpg'));

    await press('Space');
    await press('ArrowDown');
    await press('ArrowRight');
    await press('Enter');

    expect(slots()[1]).toBe('나, 가.jpg');
    expect(screen.getByText(/스페이스 키를 누르면 잡아요/)).toBeTruthy();
  });

  describe('칸이 스크롤된 채로 키보드로 옮기면', () => {
    const style = document.createElement('style');
    style.textContent = '[data-photo-grid] { overflow-y: auto; }';

    beforeEach(() => {
      columns = 2;
      document.head.append(style);
      jest
        .spyOn(Element.prototype, 'scrollIntoView')
        .mockImplementation(function (this: Element) {
          const grid = this.closest('[data-photo-grid]');

          if (grid) {
            const { top, bottom } = this.getBoundingClientRect();
            const hiddenAbove = Math.max(GRID_TOP - top, 0);
            const hiddenBelow = Math.max(bottom - GRID_TOP - GRID_HEIGHT, 0);
            grid.scrollTop += hiddenBelow - hiddenAbove;
          }
        });
    });

    afterEach(() => {
      style.remove();
      Element.prototype.scrollIntoView = jest.fn();
    });

    function scrollGrid() {
      screen.getByRole('list', { name: '옵션' }).scrollTop = 150;
    }

    it('안 넣은 사진에서 내려오면 가려진 첫 줄을 보이게 하고 거기에 놓는다', async () => {
      mount(optionsOf(['가', '나', '다', '라']));
      choose('IMG_1.jpg');
      scrollGrid();
      tile('IMG_1.jpg, IMG_1.jpg').focus();
      await press('Space');
      await press('ArrowDown');
      await press('Space');

      expect(slots()[0]).toBe('가, IMG_1.jpg');
    });

    it('위로 가면 안 넣은 사진이 아니라 가려진 윗줄로 간다', async () => {
      mount(optionsOf(['가', '나', '다', '라']));
      choose('다.jpg');
      scrollGrid();
      tile('다, 다.jpg').focus();
      await press('Space');
      await press('ArrowUp');
      await press('Space');

      expect(slots()[0]).toBe('가, 다.jpg');
    });
  });

  it('안 넣은 사진을 잡았다 그대로 놓으면 옮기지 않는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('IMG_1.jpg');
    tile('IMG_1.jpg, IMG_1.jpg').focus();
    await press('Space');
    await press('Space');

    expect(slots()).toEqual(['가, 사진 없음', '나, 사진 없음']);
  });

  it('키보드로 끄는 중에 Esc 를 누르면 원래대로이고 창은 닫히지 않는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    tile('가, 가.jpg').focus();
    await press('Space');
    await press('ArrowRight');
    await press('Escape');

    expect(slots()).toEqual(['가, 가.jpg', '나, 사진 없음']);
    expect(document.activeElement).toBe(tile('가, 가.jpg'));
    expect(screen.queryByText('고른 사진을 넣지 않고 닫을까요?')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('안 넣은 사진 자리에 놓으면 빠진다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    await drag('가, 가.jpg', [50, 250], [500, 100]);
    await drop();

    expect(slots()).toEqual(['가, 사진 없음', '나, 사진 없음']);
    expect(screen.getByText('아직 안 넣은 사진 1장')).toBeTruthy();
  });

  it.each([
    ['칸들 바깥', [150, 600], 0, 'mouse'],
    ['스크롤에 가려진 자리', [150, 180], 60, 'mouse'],
    ['터치로 끈 자리', [150, 250], 0, 'touch'],
  ] satisfies [string, [number, number], number, string][])(
    '%s에는 놓이지 않는다',
    async (_, to, scroll, pointerType) => {
      mount(optionsOf(['가', '나']));
      choose('가.jpg');
      gridScroll = scroll;
      await drag('가, 가.jpg', [50, 250], to, pointerType);
      await drop();

      expect(slots()).toEqual(['가, 가.jpg', '나, 사진 없음']);
    }
  );

  it('끄는 중에 Esc 를 누르면 원래대로이고 창은 닫히지 않는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    await drag('가, 가.jpg', [50, 250], [150, 250]);
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await wait();
    await drop();

    expect(slots()).toEqual(['가, 가.jpg', '나, 사진 없음']);
    expect(screen.queryByText('고른 사진을 넣지 않고 닫을까요?')).toBeNull();
  });
});

describe('사진 넣기', () => {
  it('한 번에 네 장씩 올리고 끝나면 닫힌다', async () => {
    const names = ['가', '나', '다', '라', '마'];
    mount(optionsOf(names));
    choose(...names.map((name) => `${name}.jpg`));
    await put();
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(4));

    expect(work).toHaveBeenLastCalledWith('saving');

    await settle('가.jpg', 'f-가');

    expect(saved().가).toBe('f-가');
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(5));

    for (const name of names.slice(1)) {
      await settle(`${name}.jpg`, `f-${name}`);
    }

    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe(
      '옵션 5개에 사진을 넣었어요.'
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(work).toHaveBeenLastCalledWith('settled');
    expect(revoked).toHaveBeenCalledWith(expect.stringContaining('blob:'));
  });

  it('바뀔 옵션을 미리 알리고, 되돌리면 그 뒤에 바꾼 사진은 남긴다', async () => {
    mount(withPhoto(optionsOf(['가', '나']), '가', 'old'));
    choose('가.jpg', '나.jpg');

    expect(
      screen.getByText(/이미 사진이 있던 옵션 1개는 새 사진으로/).textContent
    ).toContain('가');
    expect(
      tile('가, 가.jpg, 지금 사진이 바뀌어요').querySelector(
        'img[src="/files/old"]'
      )
    ).toBeTruthy();

    await put();
    await settle('가.jpg', 'f-가');
    await settle('나.jpg', 'f-나');
    changeOptions((options) =>
      setPhoto(options, { valueId: idOf('나'), before: 'f-나', after: 'mine' })
    );
    undoToast();

    expect(saved()).toEqual({ 가: 'old', 나: 'mine' });
    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe(
      '옵션 1개는 그 사이 사진이 바뀌거나 지워져서 그대로 두었어요.'
    );
  });

  it('바뀔 옵션이 많아도 이름을 모두 보여 준다', () => {
    const names = ['가', '나', '다', '라', '마'];
    mount(
      names.reduce(
        (options, name) => withPhoto(options, name, `old-${name}`),
        optionsOf(names)
      )
    );
    choose(...names.map((name) => `${name}.jpg`));

    expect(
      screen.getByText(/이미 사진이 있던 옵션 5개는/).textContent
    ).toContain('가, 나, 다, 라, 마');
  });

  it('창을 닫은 사이 바꾼 사진은 다시 넣기로 말없이 바꾸지 않는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    await put();
    fireEvent.click(screen.getByText('닫기'));
    await settle('가.jpg', null);
    changeOptions((options) =>
      setPhoto(options, { valueId: idOf('가'), before: null, after: 'mine' })
    );
    upload.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByText('다시 넣기'));
    });

    expect(upload).not.toHaveBeenCalled();
    expect(saved().가).toBe('mine');
    expect(
      screen.getByText(/이미 사진이 있던 옵션 1개는 새 사진으로/)
    ).toBeTruthy();

    await put(/^사진 1장 다시 넣기$/);
    await settle('가.jpg', 'f-가');

    expect(saved().가).toBe('f-가');

    undoToast();

    expect(saved().가).toBe('mine');
  });

  it('실패한 사진을 다른 옵션으로 옮긴 뒤 그 옵션 사진을 바꾸면 다시 묻는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    await put();
    await settle('가.jpg', null);
    fireEvent.click(tile('가, 가.jpg'));
    fireEvent.click(tile('나, 사진 없음'));
    fireEvent.click(screen.getByText('닫기'));
    changeOptions((options) =>
      setPhoto(options, { valueId: idOf('나'), before: null, after: 'mine' })
    );
    upload.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByText('다시 넣기'));
    });

    expect(upload).not.toHaveBeenCalled();
    expect(saved()).toEqual({ 가: null, 나: 'mine' });
    expect(tile('나, 가.jpg, 지금 사진이 바뀌어요')).toBeTruthy();
  });

  it('미리보기에서 열리지 않은 파일의 이름과 이유는 나머지를 올린 뒤에도 남는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg', '나.jpg');
    fireEvent.error(tile('나, 나.jpg').querySelector('img') ?? document);
    await put();
    await settle('가.jpg', 'f-가');

    expect(saved().가).toBe('f-가');
    expect(
      screen.getByText('열 수 없는 사진이에요.').parentElement?.textContent
    ).toContain('나.jpg');
    expect(work).toHaveBeenLastCalledWith('settled');
  });

  it('올리는 사이 옵션 이름을 바꿔도 그 옵션에 넣는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    await put();
    fireEvent.click(screen.getByText('닫기'));
    changeOptions((options) =>
      renameValue(options, options.groups[0].clientId, idOf('가'), '빨강')
    );
    await settle('가.jpg', 'f-가');

    expect(saved()).toEqual({ 빨강: 'f-가', 나: null });
  });

  it('마지막 옵션 종류를 지워도 남은 사진을 그만둘 수 있다', async () => {
    mount(optionsOf(['가']));
    choose('가.jpg');
    await put();
    fireEvent.click(screen.getByText('닫기'));
    await settle('가.jpg', null);
    removeKind(0);

    expect(screen.queryByText('보기')).toBeNull();
    expect(screen.queryByText('다시 넣기')).toBeNull();
    expect(screen.getByText(/사진을 넣을 옵션이 없어졌어요/)).toBeTruthy();

    fireEvent.click(screen.getByText('그만두기'));

    expect(work).toHaveBeenLastCalledWith('settled');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('사진을 넣던 종류를 지우면 다른 종류를 고른 뒤에 넣는다', async () => {
    mount(optionsOf(['가', '나'], ['가', 'S']));
    act(() => photos.current?.open());
    fireEvent.change(screen.getByLabelText('옵션 사진 파일'), {
      target: { files: [imageOf('가.jpg')] },
    });
    await put();
    fireEvent.click(screen.getByText('닫기'));
    await settle('가.jpg', null);
    removeKind(0);

    expect(screen.queryByText('다시 넣기')).toBeNull();

    fireEvent.click(screen.getByText('보기'));

    expect(screen.getByText('사진을 넣을 옵션이 없어졌어요')).toBeTruthy();
    expect(screen.queryByRole('list', { name: '옵션' })).toBeNull();
    expect(screen.getByText('이 옵션에 넣기')).toHaveProperty('disabled', true);

    fireEvent.change(screen.getByLabelText('어느 옵션에 넣을까요?'), {
      target: { value: current.groups[0].clientId },
    });
    fireEvent.click(screen.getByText('이 옵션에 넣기'));

    expect(slots()).toEqual(['가, 가.jpg', 'S, 사진 없음']);

    await put();
    await settle('가.jpg', 'f-가');

    expect(saved()).toEqual({ 가: 'f-가', S: null });
  });

  it('올리는 중에는 올린 장수와 못 올린 장수를 따로 말한다', async () => {
    mount(optionsOf(['가', '나', '다']));
    choose('가.jpg', '나.jpg', '다.jpg');
    await put();
    await settle('가.jpg', null);

    expect(
      screen.getByText('사진 3장 중 0장을 올렸어요. 1장은 못 올렸어요.')
    ).toBeTruthy();

    fireEvent.click(screen.getByText('닫기'));
    await settle('나.jpg', 'f-나');

    expect(
      screen.getByText('옵션 사진 3장 중 1장을 올렸어요. 1장은 못 올렸어요.')
    ).toBeTruthy();
  });

  it('서버가 거절한 사진은 다시 넣게 하지 않고 이름과 이유를 남긴다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg', '나.jpg');
    await put();
    await settle('가.jpg', null, new Error('rejected'));
    await settle('나.jpg', null);

    expect(
      screen.getByText('서버가 받지 않는 사진이에요.').parentElement
        ?.textContent
    ).toContain('가.jpg');
    expect(screen.getByText('사진 1장 다시 넣기')).toBeTruthy();
    expect(work).toHaveBeenLastCalledWith('failed');

    await put(/^사진 1장 다시 넣기$/);
    await settle('나.jpg', 'f-나');

    expect(work).toHaveBeenLastCalledWith('settled');
    expect(screen.getByText('넣지 못한 사진이 1장 있어요')).toBeTruthy();
    expect(screen.queryByText(/넣기$/)).toBeNull();

    fireEvent.click(screen.getByText('닫기'));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('한 장이 실패해도 나머지는 남고, 다시 넣으면 실패한 장만 올린다', async () => {
    mount(optionsOf(['가', '나', '다']));
    choose('가.jpg', '나.jpg', '다.jpg');
    await put();
    await settle('가.jpg', 'f-가');
    await settle('나.jpg', null);
    await settle('다.jpg', 'f-다');

    expect(saved()).toEqual({ 가: 'f-가', 나: null, 다: 'f-다' });
    expect(screen.getByText('올리지 못했어요')).toBeTruthy();
    expect(work).toHaveBeenLastCalledWith('failed');

    upload.mockClear();
    await put(/^사진 1장 다시 넣기$/);
    await settle('나.jpg', 'f-나');

    expect(upload).toHaveBeenCalledTimes(1);
    expect(saved()).toEqual({ 가: 'f-가', 나: 'f-나', 다: 'f-다' });

    undoToast();

    expect(saved()).toEqual({ 가: null, 나: null, 다: null });
  });

  it('올리는 중에 창을 닫아도 계속 넣고, 실패하면 표 위에서 다시 넣는다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg', '나.jpg');
    await put();
    fireEvent.click(screen.getByText('닫기'));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('옵션 사진 2장 중 0장을 올렸어요.')).toBeTruthy();

    await settle('가.jpg', 'f-가');
    await settle('나.jpg', null);

    expect(saved()).toEqual({ 가: 'f-가', 나: null });
    expect(screen.getByRole('alert').textContent).toContain(
      '옵션 사진 1장을 올리지 못했어요.'
    );

    await act(async () => {
      fireEvent.click(screen.getByText('다시 넣기'));
    });
    await settle('나.jpg', 'f-나');

    expect(saved()).toEqual({ 가: 'f-가', 나: 'f-나' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('올리는 사이 지운 옵션과 직접 바꾼 사진에는 넣지 않는다', async () => {
    mount(optionsOf(['가', '나', '다']));
    choose('가.jpg', '나.jpg', '다.jpg');
    await put();
    fireEvent.click(screen.getByText('닫기'));
    changeOptions((options) =>
      setPhoto(removeValue(options, options.groups[0].clientId, idOf('가')), {
        valueId: idOf('나'),
        before: null,
        after: 'mine',
      })
    );
    await settle('가.jpg', 'f-가');
    await settle('나.jpg', 'f-나');
    await settle('다.jpg', 'f-다');

    expect(saved()).toEqual({ 나: 'mine', 다: 'f-다' });
    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe(
      '옵션 1개에 사진을 넣었어요. 2장은 그 사이 옵션이 지워지거나 사진이 바뀌어서 넣지 않았어요.'
    );
  });

  it('실패한 사진의 옵션을 지워도 남은 사진을 정리할 수 있다', async () => {
    mount(optionsOf(['가', '나']));
    choose('가.jpg');
    await put();
    fireEvent.click(screen.getByText('닫기'));
    await settle('가.jpg', null);
    changeOptions((options) =>
      removeValue(options, options.groups[0].clientId, idOf('가'))
    );
    fireEvent.click(screen.getByText('그만두기'));

    expect(work).toHaveBeenLastCalledWith('settled');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('올릴 때 열 수 없는 사진은 이유를 알리고 나머지를 넣는다', async () => {
    mount(optionsOf(['가', '나']));
    const create = URL.createObjectURL;
    choose('가.jpg', '나.jpg');
    URL.createObjectURL = (source) => {
      const url = create(source);

      if (source instanceof File && source.name === '나.jpg') {
        mockUnreadable.add(url);
      }

      return url;
    };
    await put();
    await settle('가.jpg', 'f-가');
    URL.createObjectURL = create;

    expect(saved()).toEqual({ 가: 'f-가', 나: null });
    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe(
      '옵션 1개에 사진을 넣었어요. 1장은 넣지 못했어요.'
    );
    expect(
      screen.getByText('열 수 없는 사진이에요.').parentElement?.textContent
    ).toContain('나.jpg');
  });
});

describe('한 장씩', () => {
  it('빈 칸은 사진을 골라 정사각형으로 잘라 넣고 되돌릴 수 있다', async () => {
    mount(optionsOf(['가']));
    act(() => photos.current?.edit(idOf('가')));
    await pickOne('a.jpg');

    expect(screen.getByText('a.jpg 1 1000')).toBeTruthy();

    fireEvent.click(screen.getByText('자르기'));

    expect(saved()).toEqual({ 가: 'cropped' });
    expect(screen.queryByTestId('crop')).toBeNull();

    undoToast();

    expect(saved()).toEqual({ 가: null });
  });

  it('이 화면에서 올린 사진은 원본에서, 전에 올린 사진은 잘린 것에서 다시 자른다', async () => {
    mount(withPhoto(optionsOf(['가', '나']), '나', 'old'));
    choose('가.jpg');
    await put();
    await settle('가.jpg', 'f-가');
    act(() => photos.current?.edit(idOf('가')));

    expect(screen.getByText('가.jpg 1 1000')).toBeTruthy();

    act(() => photos.current?.edit(idOf('나')));

    expect(screen.getByText('old 1 1000')).toBeTruthy();

    fireEvent.click(screen.getByText('다른 사진'));
    await pickOne('b.jpg');

    expect(screen.getByText('b.jpg 1 1000')).toBeTruthy();
  });

  it('파일을 고른 순간부터 끝나지 않은 일로 보고, 떠난 뒤에 온 결과는 넣지 않는다', async () => {
    const { unmount } = mount(optionsOf(['가']));
    act(() => photos.current?.edit(idOf('가')));
    fireEvent.change(screen.getByLabelText('옵션 사진 한 장'), {
      target: { files: [imageOf('a.jpg')] },
    });

    expect(work).toHaveBeenLastCalledWith('unsaved');
    expect(screen.queryByTestId('crop')).toBeNull();

    await act(async () => undefined);

    expect(screen.getByTestId('crop')).toBeTruthy();

    unmount();
    mockFinishCrop('late');

    expect(saved()).toEqual({ 가: null });
    expect(toast).not.toHaveBeenCalled();
  });

  it('열 수 없는 한 장은 알리고 끝난 일로 돌아간다', async () => {
    mount(optionsOf(['가']));
    const create = URL.createObjectURL;
    URL.createObjectURL = (source) => {
      const url = create(source);
      mockUnreadable.add(url);

      return url;
    };
    act(() => photos.current?.edit(idOf('가')));
    await pickOne('a.jpg');
    URL.createObjectURL = create;

    expect(toast.error).toHaveBeenCalledWith('열 수 없는 사진이에요.');
    expect(work).toHaveBeenLastCalledWith('settled');
  });

  it('지우고 되돌려도 그 사이 넣은 사진은 남는다', () => {
    mount(withPhoto(optionsOf(['가']), '가', 'old'));
    act(() => photos.current?.remove(idOf('가')));

    expect(saved()).toEqual({ 가: null });

    changeOptions((options) =>
      setPhoto(options, { valueId: idOf('가'), before: null, after: 'new' })
    );
    undoToast(0);

    expect(saved()).toEqual({ 가: 'new' });
  });
});
