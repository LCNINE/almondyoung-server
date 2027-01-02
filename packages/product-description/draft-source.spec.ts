import type { ExtractedImage } from './draft';
import { toDraftSource } from './draft-source';

const fileIdOf = (n: number) => `018f70fb-8a0f-7d44-9f1b-4d6f563a000${n}`;
const image = (order: number, over: Partial<ExtractedImage> = {}): ExtractedImage => ({
  fileId: fileIdOf(order),
  order,
  kind: '제품컷',
  content: `사진 ${order}`,
  sameProduct: true,
  duplicateOf: null,
  ...over,
});
const from = (text: string, ...orders: number[]) => ({ text, sourceFileIds: orders.map(fileIdOf) });

describe('toDraftSource', () => {
  it('문장마다 번호를 붙이고, 번호로 사진을 찾게 한다', () => {
    const { analysis, sources } = toDraftSource({
      images: [image(2), image(1)],
      facts: { brand: 'A', origin: ' ', other: 'x' },
      features: [from('둘째', 2), from('첫째', 2, 1)],
      usageSteps: [from('흔든다', 2)],
      cautions: [from('냉장', 1)],
    });

    expect(analysis).toEqual({
      images: [
        { kind: '제품컷', content: '사진 1' },
        { kind: '제품컷', content: '사진 2' },
      ],
      facts: { brand: 'A' },
      features: [
        { id: 'src-1', text: '첫째' },
        { id: 'src-2', text: '둘째' },
      ],
      usageSteps: [{ id: 'src-3', text: '흔든다' }],
      cautions: [{ id: 'src-4', text: '냉장' }],
    });
    expect(sources.get('src-1')).toEqual([fileIdOf(1), fileIdOf(2)]);
    expect(JSON.stringify(analysis)).not.toContain(fileIdOf(1));
  });

  it('받은 사진에 출처가 없는 문장은 쓰지 않는다', () => {
    const { analysis } = toDraftSource({
      images: [image(1)],
      features: [from('남의 사진', 9), from('섞임', 9, 1), { text: '없음', sourceFileIds: [] }],
    });

    expect(analysis.features).toEqual([{ id: 'src-1', text: '섞임' }]);
  });

  it('옛 화면이 보낸 글자뿐인 문장과 순서 없는 사진을 받는다', () => {
    const { analysis, photos } = toDraftSource({
      images: [2, 1].map((n) => ({ fileId: fileIdOf(n), kind: '모르는 것', content: '글' })),
      facts: {},
      features: ['가벼움', ' '],
      usageSteps: ['흔든다'],
      cautions: [],
    });

    expect(photos.map(({ fileId, order, kind }) => [fileId, order, kind])).toEqual([
      [fileIdOf(2), 0, '기타'],
      [fileIdOf(1), 1, '기타'],
    ]);
    expect(analysis.features).toEqual([{ id: 'src-1', text: '가벼움' }]);
    expect(analysis.usageSteps).toEqual([{ id: 'src-2', text: '흔든다' }]);
  });

  it('같은 파일은 한 번만 쓰고, 사진 표시로 쓸 수 없는 파일도 넣지 못했다고 알리도록 남긴다', () => {
    const { analysis, photos } = toDraftSource({
      images: [image(1), image(2, { fileId: fileIdOf(1) }), image(3, { fileId: 'x"} ' })],
    });

    expect(photos.map(({ order }) => order)).toEqual([1, 3]);
    expect(analysis.images).toHaveLength(2);
  });

  it.each([null, 'x', { images: 'x' }, { images: [null, 1, {}] }])('사진이 없으면 비어 있다: %p', (raw) => {
    expect(toDraftSource(raw).analysis.images).toEqual([]);
  });
});
