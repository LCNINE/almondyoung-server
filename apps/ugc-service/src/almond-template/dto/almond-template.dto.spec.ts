import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpsertAlmondTemplateDto } from './almond-template.dto';

const body = (printCheck?: unknown) => ({
  design: { version: 1 },
  thumbnailSvg: '<svg></svg>',
  status: 'draft',
  ...(printCheck === undefined ? {} : { printCheck }),
});

const errorsOf = async (plain: object) =>
  (await validate(plainToInstance(UpsertAlmondTemplateDto, plain))).map((error) => error.property);

describe('UpsertAlmondTemplateDto', () => {
  it('accepts a body without a print check', async () => {
    expect(await errorsOf(body())).toEqual([]);
  });

  it('accepts a print check object', async () => {
    expect(await errorsOf(body({ issues: [], warnings: ['낮은 해상도'] }))).toEqual([]);
  });

  it.each([[[]], [[{ issues: [], warnings: [] }]], ['ok'], [1]])('rejects a print check given as %j', async (value) => {
    expect(await errorsOf(body(value))).toEqual(['printCheck']);
  });

  it('rejects a print check without issues', async () => {
    expect(await errorsOf(body({ warnings: [] }))).toEqual(['printCheck']);
  });
});
