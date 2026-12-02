import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { labelSkipReasonText } from './inventory-label';

describe('라벨 건너뜀 사유', () => {
  it.each([
    ['UNSUPPORTED_CODE', 'sku-50x30', '이 값은 아직 바코드로 찍을 수 없어요'],
    ['NO_BARCODE', 'sku-30x10', '등록된 바코드가 없어요'],
    ['NOT_FOUND', 'location', '찾을 수 없어요'],
    ['BARCODE_TOO_WIDE', 'sku-30x10', '바코드가 길어 1×3 에 안 들어가요. 3×5 를 쓰세요'],
    ['BARCODE_TOO_WIDE', 'sku-50x30', '바코드가 길어 라벨에 안 들어가요'],
    ['BARCODE_TOO_WIDE', 'location', '바코드가 길어 라벨에 안 들어가요'],
  ] as const)('%s · %s → %s', (reason, context, text) => {
    expect(labelSkipReasonText(reason, context)).toBe(text);
  });

  it('물류앱이 그대로 가져가므로 밖을 import 하지 않는다', () => {
    const source = readFileSync(join(__dirname, 'inventory-label.ts'), 'utf8');
    expect(source).not.toMatch(/^\s*import\s|\bfrom\s+['"]|require\(/m);
  });
});
