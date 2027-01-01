import { NO_OPTIONS, addGroup, addValues, removeValue } from './option-edits';
import {
  countKept,
  findValue,
  pickPhotoGroup,
  readRowPhotos,
  setPhoto,
  undoPhotos,
} from './option-photos';

function setup() {
  const first = addGroup(NO_OPTIONS);
  const colorId = first.groups[0].clientId;
  const colors = addValues(first, colorId, ['빨강', '파랑']);
  const second = addGroup(colors);
  const sizeId = second.groups[1].clientId;
  const options = addValues(second, sizeId, ['S', 'M']);
  const [red, blue] = options.groups[0].values.map((value) => value.clientId);
  const [small] = options.groups[1].values.map((value) => value.clientId);

  return { options, colorId, sizeId, red, blue, small };
}

function photosByRow(...input: Parameters<typeof readRowPhotos>) {
  return [...readRowPhotos(...input).values()].map(({ name, photoId }) => [
    name,
    photoId,
  ]);
}

it('사진 종류는 고른 것, 사진이 있는 것, 맨 앞 순서로 정한다', () => {
  const { options, colorId, sizeId, small } = setup();
  const withPhoto = setPhoto(options, {
    valueId: small,
    before: null,
    after: 'f1',
  });

  expect(pickPhotoGroup(options.groups, null)?.clientId).toBe(colorId);
  expect(pickPhotoGroup(withPhoto.groups, null)?.clientId).toBe(sizeId);
  expect(pickPhotoGroup(withPhoto.groups, colorId)?.clientId).toBe(colorId);
  expect(pickPhotoGroup([], null)).toBeUndefined();
});

it('줄의 사진은 고른 종류의 것이고, 없으면 다른 종류의 사진을 보여 준다', () => {
  const { options, colorId, red, small } = setup();
  const photos = setPhoto(
    setPhoto(options, { valueId: red, before: null, after: 'red' }),
    { valueId: small, before: null, after: 'small' }
  );

  expect(photosByRow(photos.rows, photos.groups, colorId)).toEqual([
    ['빨강', 'red'],
    ['빨강', 'red'],
    ['S', 'small'],
    ['파랑', null],
  ]);
});

it('사진을 넣어도 표의 줄은 그대로다', () => {
  const { options, red } = setup();
  const next = setPhoto(options, { valueId: red, before: null, after: 'f1' });

  expect(next.rows).toBe(options.rows);
  expect(findValue(next.groups, red)?.imageFileId).toBe('f1');
});

it('지운 옵션이나 그 사이 바뀐 사진에는 넣지 않는다', () => {
  const { options, colorId, red } = setup();
  const change = { valueId: red, before: null, after: 'f1' };
  const removed = removeValue(options, colorId, red);
  const changed = setPhoto(options, { ...change, after: 'other' });

  expect(setPhoto(removed, change)).toBe(removed);
  expect(setPhoto(changed, change)).toBe(changed);
});

it('되돌리기는 그 뒤에 바꾼 사진을 건드리지 않는다', () => {
  const { options, red, blue } = setup();
  const changes = [
    { valueId: red, before: null, after: 'f1' },
    { valueId: blue, before: null, after: 'f2' },
  ];
  const added = changes.reduce(setPhoto, options);
  const edited = setPhoto(added, { valueId: blue, before: 'f2', after: 'f3' });
  const undone = undoPhotos(edited, changes);

  expect(countKept(edited, changes)).toBe(1);
  expect(findValue(undone.groups, red)?.imageFileId).toBeNull();
  expect(findValue(undone.groups, blue)?.imageFileId).toBe('f3');
});
