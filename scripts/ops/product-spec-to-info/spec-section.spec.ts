import { extractSpecSection } from './spec-section';

const body = [
  '# 일본 블랙 고양이 엠보 네일스티커 1매',
  '',
  '## 제품 특징',
  '엠보 가공으로 입체감을 냅니다.',
  '',
  '## 상세 스펙',
  '| 항목 | 내용 |',
  '| --- | --- |',
  '| 브랜드 | 백억언니 |',
  '| 용량/사이즈 | 1매 / 7.5x10cm |',
  '| 원산지 |  |',
  '| 구성 | 1EA |',
  '| 유통기한 | 별도표기 |',
  '',
  '::product-image{fileId="spec-1" alt=""}',
  '',
  '## 사용 시 주의사항',
  '- 모니터 환경에 따라 색이 다를 수 있습니다.',
].join('\n');

describe('extractSpecSection', () => {
  it('스펙 표 값을 상품정보 칸으로 옮긴다', () => {
    const result = extractSpecSection(body);

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.brand).toBe('백억언니');
    expect(result.productInfo).toEqual({
      capacity: '1매 / 7.5x10cm',
      composition: '1EA',
      expirationDate: '별도표기',
    });
  });

  it('섹션 제목과 표만 지우고 앞뒤 섹션과 이미지 지시자는 남긴다', () => {
    const result = extractSpecSection(body);

    if (result.kind !== 'ok') throw new Error(result.kind);
    expect(result.stripped).not.toContain('상세 스펙');
    expect(result.stripped).not.toContain('| 브랜드 |');
    expect(result.stripped).toContain('## 제품 특징\n엠보 가공으로 입체감을 냅니다.');
    expect(result.stripped).toContain('::product-image{fileId="spec-1" alt=""}');
    expect(result.stripped).toContain('## 사용 시 주의사항');
    expect(result.stripped).not.toMatch(/\n{3,}/);
  });

  it('마지막 섹션 뒤의 해시태그 줄은 남긴다', () => {
    const result = extractSpecSection(
      ['## 상세 스펙', '| 항목 | 내용 |', '| --- | --- |', '| 브랜드 | Permablend |', '', '#반영구 #색소'].join('\n'),
    );

    if (result.kind !== 'ok') throw new Error(result.kind);
    expect(result.stripped.trim()).toBe('#반영구 #색소');
  });

  it('섹션이 없으면 none', () => {
    expect(extractSpecSection('## 제품 특징\n본문').kind).toBe('none');
  });

  it('표 밖의 글이 섹션에 있으면 지우지 않고 건너뛴다', () => {
    const result = extractSpecSection(['## 상세 스펙', '용량은 옵션마다 다릅니다.', '| 브랜드 | A |'].join('\n'));

    expect(result.kind).toBe('skip');
  });

  it('모르는 항목은 건너뛰기 사유가 된다', () => {
    const result = extractSpecSection(
      ['## 상세 스펙', '| 항목 | 내용 |', '| --- | --- |', '| 색상 | 블랙 |'].join('\n'),
    );

    expect(result.kind).toBe('skip');
  });
});
