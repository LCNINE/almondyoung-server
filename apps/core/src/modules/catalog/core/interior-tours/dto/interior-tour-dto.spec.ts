import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../../../platform/http/validation-pipe';
import { CreateInteriorTourDto, SaveInteriorTourContactDto, UpdateInteriorTourDto } from './index';

const pipe = createGlobalValidationPipe();

const UUID_A = '0198a000-0000-7000-8000-000000000001';
const UUID_B = '0198a000-0000-7000-8000-000000000002';

async function transform<T>(value: unknown, metatype: ArgumentMetadata['metatype']) {
  return (await pipe.transform(value, { type: 'body', metatype, data: '' })) as T;
}

function uuids(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `0198a000-0000-7000-8000-${String(i).padStart(12, '0')}`);
}

const valid = { name: '매장', categoryId: UUID_A, photoFileIds: [UUID_B] };

describe('CreateInteriorTourDto', () => {
  it('최소 입력을 받는다', async () => {
    const dto = await transform<CreateInteriorTourDto>(valid, CreateInteriorTourDto);

    expect(dto).toMatchObject({ name: '매장', photoFileIds: [UUID_B] });
  });

  it('이름 앞뒤 공백을 자른다', async () => {
    const dto = await transform<CreateInteriorTourDto>({ ...valid, name: '  매장  ' }, CreateInteriorTourDto);

    expect(dto.name).toBe('매장');
  });

  it('공백만 있는 이름을 거부한다', async () => {
    await expect(transform({ ...valid, name: '   ' }, CreateInteriorTourDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('사진이 없으면 거부한다', async () => {
    await expect(transform({ ...valid, photoFileIds: [] }, CreateInteriorTourDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('정해진 평수 구간과 null 은 받고 다른 값은 거부한다', async () => {
    await expect(transform({ ...valid, areaBand: '16_20' }, CreateInteriorTourDto)).resolves.toMatchObject({
      areaBand: '16_20',
    });
    await expect(transform({ ...valid, areaBand: null }, UpdateInteriorTourDto)).resolves.toMatchObject({
      areaBand: null,
    });
    await expect(transform({ ...valid, areaBand: '12' }, CreateInteriorTourDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('사진 31장을 거부하고 30장은 받는다', async () => {
    await expect(transform({ ...valid, photoFileIds: uuids(31) }, CreateInteriorTourDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(transform({ ...valid, photoFileIds: uuids(30) }, CreateInteriorTourDto)).resolves.toBeDefined();
  });

  it('투어 사이트 용량 104857601 바이트를 거부하고 104857600 은 받는다', async () => {
    await expect(transform({ ...valid, siteSizeBytes: 104857601 }, CreateInteriorTourDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(transform({ ...valid, siteSizeBytes: 104857600 }, CreateInteriorTourDto)).resolves.toBeDefined();
  });

  it('투어 사이트 주소 2049자를 거부하고 2048자는 받는다', async () => {
    await expect(
      transform({ ...valid, siteUrl: 'a'.repeat(2049) }, CreateInteriorTourDto),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(transform({ ...valid, siteUrl: 'a'.repeat(2048) }, CreateInteriorTourDto)).resolves.toBeDefined();
  });

  it('연락처는 ID 로 받고 null 도 받는다', async () => {
    await expect(transform({ ...valid, contactId: UUID_A }, CreateInteriorTourDto)).resolves.toBeDefined();
    await expect(transform({ ...valid, contactId: null }, CreateInteriorTourDto)).resolves.toBeDefined();
    await expect(transform({ ...valid, contactId: 'x' }, CreateInteriorTourDto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('SaveInteriorTourContactDto', () => {
  it('이름과 번호를 받고 앞뒤 공백을 자른다', async () => {
    const dto = await transform<SaveInteriorTourContactDto>(
      { name: ' 홈랩스 대표 ', phone: ' 010-0000-0000 ' },
      SaveInteriorTourContactDto,
    );

    expect(dto).toMatchObject({ name: '홈랩스 대표', phone: '010-0000-0000' });
  });

  it.each([{ name: '', phone: '010-0000-0000' }, { name: '대표', phone: '12345' }, { name: '대표' }])(
    '%p 는 거부한다',
    async (body) => {
      await expect(transform(body, SaveInteriorTourContactDto)).rejects.toBeInstanceOf(BadRequestException);
    },
  );
});

describe('UpdateInteriorTourDto', () => {
  it('일부 필드만 받는다', async () => {
    const dto = await transform<UpdateInteriorTourDto>({ isPublished: false }, UpdateInteriorTourDto);

    expect(dto.isPublished).toBe(false);
  });

  it.each([{ name: null }, { categoryId: null }, { photoFileIds: null }, { isPublished: null }])(
    'null 을 받을 수 없는 필드는 %p 를 거부한다',
    async (body) => {
      await expect(transform(body, UpdateInteriorTourDto)).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('비울 수 있는 필드는 null 을 받는다', async () => {
    await expect(
      transform(
        { siteUrl: null, siteFileName: null, siteSizeBytes: null, contactId: null },
        UpdateInteriorTourDto,
      ),
    ).resolves.toBeDefined();
  });

  it('이름을 보내면 공백을 자르고 공백만이면 거부한다', async () => {
    const dto = await transform<UpdateInteriorTourDto>({ name: ' 매장 ' }, UpdateInteriorTourDto);

    expect(dto.name).toBe('매장');
    await expect(transform({ name: '  ' }, UpdateInteriorTourDto)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('보낸 필드는 같은 규칙으로 검사한다', async () => {
    await expect(transform({ photoFileIds: [] }, UpdateInteriorTourDto)).rejects.toBeInstanceOf(BadRequestException);
  });
});
