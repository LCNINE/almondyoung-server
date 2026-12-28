import { BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { CreateSkuDto } from './create-sku.dto';

function validate(name: unknown) {
  return createGlobalValidationPipe().transform({ name }, { type: 'body', metatype: CreateSkuDto });
}

describe('CreateSkuDto', () => {
  it.each([
    ['한글', '가'],
    ['이모지', '😀'],
  ])('이름은 %s 255자까지 받는다', async (_name, letter) => {
    await expect(validate(letter.repeat(255))).resolves.toMatchObject({ name: letter.repeat(255) });
    await expect(validate(letter.repeat(256))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('칸이 세는 대로 이모지 모양 선택자도 한 글자로 센다', async () => {
    await expect(validate('❤\uFE0F'.repeat(127))).resolves.toBeDefined();
    await expect(validate('❤\uFE0F'.repeat(128))).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([[''], [null], [undefined], [1]])('이름이 %p 이면 거절한다', async (name) => {
    await expect(validate(name)).rejects.toBeInstanceOf(BadRequestException);
  });
});
