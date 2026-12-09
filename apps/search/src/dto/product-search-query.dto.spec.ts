import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ProductSearchQueryDto } from './product-search-query.dto';

describe('ProductSearchQueryDto.visitId', () => {
  it.each(['abc', '', '123'])('visitId 가 UUID 가 아니면 오류 없이 비운다: %p', (raw) => {
    const dto = plainToInstance(ProductSearchQueryDto, { q: '테이프', visitId: raw });
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.visitId).toBeUndefined();
  });

  it('UUID 면 소문자로 맞춰 남긴다', () => {
    const dto = plainToInstance(ProductSearchQueryDto, {
      q: '테이프',
      visitId: '3F2B6C1E-8A4D-4E0B-9C57-2D1A0F6B7E90',
    });
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.visitId).toBe('3f2b6c1e-8a4d-4e0b-9c57-2d1a0f6b7e90');
  });
});
