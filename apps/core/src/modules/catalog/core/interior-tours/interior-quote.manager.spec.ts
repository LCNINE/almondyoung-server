import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CustomerPrintFileNotFoundError } from '../../../print-order/clients/customer-print-file.client';
import { CreateInteriorQuoteDto } from './dto';
import { InteriorQuoteManager, recipientOf } from './interior-quote.manager';

const ID = '0198a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';
const TOUR = '0198a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5c';
const FILE = '0198a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5d';
const CONTACT = '0198a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5e';

const body = (patch: Record<string, unknown> = {}) =>
  plainToInstance(CreateInteriorQuoteDto, {
    id: ID,
    tourIds: [TOUR],
    likes: ['MOOD'],
    region: '부천 중동',
    areaM2: 39.7,
    timing: 'NOW',
    budget: 'UNDECIDED',
    name: '김원장',
    phone: '010-0000-0000',
    files: [],
    consent: true,
    ...patch,
  });

function make(
  options: { selects?: unknown[][]; contactEmail?: string | null; file?: unknown; inserted?: boolean } = {},
) {
  const selects = [...(options.selects ?? [[], [{ total: 0 }]])];
  const inserted: Record<string, unknown>[] = [];
  const trx = {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        inserted.push(values);
        return {
          onConflictDoNothing: () => ({
            returning: () => Promise.resolve(options.inserted === false ? [] : [{ createdAt: new Date() }]),
          }),
        };
      },
    }),
  };
  const db = {
    db: { select: () => ({ from: () => ({ where: () => Promise.resolve(selects.shift() ?? []) }) }) },
    run: (cb: (tx: typeof trx) => Promise<unknown>) => cb(trx),
  };
  const enqueue = jest.fn().mockResolvedValue(undefined);
  const tour = {
    id: TOUR,
    name: '매장',
    categoryName: '네일',
    contactId: CONTACT,
    contactEmail: options.contactEmail === undefined ? 'builder@example.com' : options.contactEmail,
    photoFileIds: ['p1'],
    siteUrl: null,
  };
  const files = {
    inspect: jest
      .fn()
      .mockImplementation(() =>
        options.file instanceof Error
          ? Promise.reject(options.file)
          : Promise.resolve(options.file ?? { uploadedBy: 'me', contextId: 'interior-quote-file', status: 'active' }),
      ),
    link: jest.fn().mockResolvedValue('https://signed'),
  };
  const manager = new InteriorQuoteManager(
    db as never,
    { enqueue } as never,
    { findPublished: () => Promise.resolve([tour]) } as never,
    files as never,
    { get: () => 'https://file.example/' } as never,
  );
  return { manager, enqueue, inserted, files, trx };
}

describe('InteriorQuoteManager.submit', () => {
  it('저장과 메일 이벤트를 같은 트랜잭션에 남긴다', async () => {
    const { manager, enqueue, inserted, trx } = make();
    await manager.submit('me', body());

    expect(inserted[0]).toMatchObject({ id: ID, customerId: 'me', contactId: CONTACT, note: null });
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          recipientEmail: 'builder@example.com',
          tours: [expect.objectContaining({ photoUrl: 'https://file.example/files/public/p1' })],
        }),
      }),
      trx,
    );
  });

  it.each([
    ['image/jpeg', true],
    ['image/heic', false],
    ['video/mp4', false],
  ])('%s 파일이 메일에 바로 보일 사진인지(%s) 알린다', async (mimeType, isImage) => {
    const file = { uploadedBy: 'me', contextId: 'interior-quote-file', status: 'active', mimeType };
    const { manager, enqueue } = make({ file });
    await manager.submit('me', body({ files: [{ fileId: FILE, kind: 'site' }] }));

    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ files: [{ fileId: FILE, kind: 'site', isImage }] }),
      }),
      expect.anything(),
    );
  });

  it('같은 신청을 다시 보내면 메일을 또 보내지 않는다', async () => {
    const again = make({ selects: [[{ customerId: 'me' }]] });
    await again.manager.submit('me', body());
    expect(again.enqueue).not.toHaveBeenCalled();

    const race = make({ inserted: false });
    await race.manager.submit('me', body());
    expect(race.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ['남의 파일', { uploadedBy: 'other', contextId: 'interior-quote-file', status: 'active' }],
    ['다른 용도의 파일', { uploadedBy: 'me', contextId: 'review-media', status: 'active' }],
    ['업로드가 안 끝난 파일', { uploadedBy: 'me', contextId: 'interior-quote-file', status: 'pending' }],
    ['없는 파일', new CustomerPrintFileNotFoundError('x')],
  ])('%s은 받지 않는다', async (_name, file) => {
    const { manager, inserted } = make({ file });
    await expect(manager.submit('me', body({ files: [{ fileId: FILE, kind: 'site' }] }))).rejects.toThrow('올린 파일');
    expect(inserted).toEqual([]);
  });

  it('사진을 안 골랐거나, 넓이와 계약서가 둘 다 없으면 받지 않는다', async () => {
    await expect(make().manager.submit('me', body({ tourIds: [] }))).rejects.toThrow('사진');
    await expect(make().manager.submit('me', body({ areaM2: undefined }))).rejects.toThrow('넓이');
    await expect(
      make().manager.submit('me', body({ areaM2: undefined, files: [{ fileId: FILE, kind: 'lease' }] })),
    ).resolves.toBeUndefined();
  });

  it('하루 다섯 건을 넘기지 못한다', async () => {
    const { manager } = make({ selects: [[], [{ total: 5 }]] });
    await expect(manager.submit('me', body())).rejects.toThrow('내일 다시');
  });

  it('받을 이메일이 없으면 받은 척하지 않는다', async () => {
    const { manager, inserted } = make({ contactEmail: null });
    await expect(manager.submit('me', body())).rejects.toThrow('전화로');
    expect(inserted).toEqual([]);
  });
});

describe('InteriorQuoteManager.openSharedFile', () => {
  it('그 신청에 든 파일만 연다', async () => {
    const row = [{ customerId: 'me', files: [{ fileId: FILE, kind: 'site' }] }];
    await expect(make({ selects: [row] }).manager.openSharedFile('t', FILE)).resolves.toBe('https://signed');
    await expect(make({ selects: [row] }).manager.openSharedFile('t', ID)).rejects.toThrow('not found');
    await expect(make({ selects: [[]] }).manager.openSharedFile('bad', FILE)).rejects.toThrow('not found');
  });
});

describe('recipientOf', () => {
  it('고른 매장이 없으면 가장 많은 매장을 맡은 연락처로 보낸다', () => {
    const a = { contactId: 'a', contactEmail: 'a@example.com' };
    const b = { contactId: 'b', contactEmail: 'b@example.com' };
    expect(recipientOf([], [a, b, b, { contactId: 'c', contactEmail: null }])).toEqual({
      contactId: 'b',
      email: 'b@example.com',
    });
    expect(recipientOf([a], [b, b])).toEqual({ contactId: 'a', email: 'a@example.com' });
  });
});

describe('CreateInteriorQuoteDto', () => {
  const problems = (patch: Record<string, unknown>) => validateSync(body(patch)).map((error) => error.property);

  it('동의가 없거나 형식이 틀리면 막고, 위치의 줄바꿈은 한 칸으로 줄인다', () => {
    expect(problems({})).toEqual([]);
    expect(problems({ consent: false })).toEqual(['consent']);
    expect(problems({ phone: '12' })).toEqual(['phone']);
    expect(problems({ files: [{ fileId: 'x', kind: 'site' }] })).toEqual(['files']);
    expect(body({ region: ' 부천\n 중동 ' }).region).toBe('부천 중동');
  });
});
