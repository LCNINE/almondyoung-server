import { labelPrintDocument, totalCopies } from './label-print-document';

const image = (copies: number, png = 'iVBORw0KGgo=', widthMm = 30, heightMm = 10) => ({
  widthMm,
  heightMm,
  copies,
  png,
});

describe('labelPrintDocument', () => {
  it('쪽 크기를 라벨 mm 로 두고 그림을 장수만큼 한 쪽씩 싣는다', () => {
    const html = labelPrintDocument([image(2, 'AAAA'), image(1, 'BBBB')]);
    expect(html).toContain('@page { size: 30mm 10mm; margin: 0; }');
    expect(html).toContain('width: 30mm; height: 10mm');
    expect(html.match(/<img /g)).toHaveLength(3);
    expect(html.indexOf('base64,AAAA')).toBeLessThan(html.indexOf('base64,BBBB'));
  });

  it('라벨마다 쪽을 넘기되 마지막 장 뒤에는 빈 쪽을 만들지 않고, 그림을 늘리지 않는다', () => {
    const html = labelPrintDocument([image(2, 'AAAA', 50, 30)]);
    expect(html).toContain('@page { size: 50mm 30mm; margin: 0; }');
    expect(html).toContain('width: 50mm; height: 30mm; image-rendering: pixelated; break-after: page;');
    expect(html).toContain('img:last-child { break-after: auto; }');
  });

  it('크기가 섞이면 던진다', () => {
    expect(() => labelPrintDocument([image(1), image(1, 'AAAA', 50, 30)])).toThrow('같은 크기');
  });

  it('base64 가 아닌 값은 문서에 넣지 않는다', () => {
    expect(() => labelPrintDocument([image(1, '"><script>')])).toThrow('올바르지');
  });

  it('찍을 것이 없으면 던진다', () => {
    expect(() => labelPrintDocument([])).toThrow('없습니다');
  });

  it('총 장수는 장수의 합이다', () => {
    expect(totalCopies([image(3), image(2)])).toBe(5);
  });
});
