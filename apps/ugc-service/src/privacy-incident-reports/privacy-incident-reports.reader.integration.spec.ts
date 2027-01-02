import { randomUUID } from 'crypto';
import { like } from 'drizzle-orm';
import { NotFoundError } from '@app/shared';
import { privacyIncidentReportImages, privacyIncidentReports } from '../db/schema';
import { makeTestDb, type TestDrizzle } from '../shop-listings/__tests__/shop-listing-test-db';
import { PrivacyIncidentReportsReader } from './privacy-incident-reports.reader';

/**
 * 실행: DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ugc \
 *   npx jest --runInBand --testPathPattern="privacy-incident-reports.reader.integration"
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('PrivacyIncidentReportsReader (integration)', () => {
  // 이름 접두어로 이 스위트의 행만 다룬다 — 같은 DB 를 쓰는 다른 스펙의 행을 건드리지 않는다.
  const prefix = `it${randomUUID().slice(0, 6)}`;
  const phoneA = `010${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const phoneB = `011${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  let db: TestDrizzle;
  let end: () => Promise<void>;
  let reader: PrivacyIncidentReportsReader;
  const ids = { first: randomUUID(), second: randomUUID(), other: randomUUID() };
  const files = { first: randomUUID(), second1: randomUUID(), second2: randomUUID() };

  const at = (minute: number) => new Date(Date.UTC(2001, 2, 4, 3, minute));

  beforeAll(async () => {
    const t = makeTestDb(DATABASE_URL as string);
    db = t.db;
    end = () => t.sql.end();
    reader = new PrivacyIncidentReportsReader(t.dbService);
    await db.insert(privacyIncidentReports).values([
      { id: ids.first, name: `${prefix}김원장`, phoneNumber: phoneA, consentedAt: at(0), createdAt: at(0) },
      {
        id: ids.second,
        name: `${prefix}김원장`,
        phoneNumber: phoneA,
        damageDescription: '스팸 전화가 늘었습니다',
        consentedAt: at(1),
        createdAt: at(1),
      },
      { id: ids.other, name: `${prefix}100%_박원장`, phoneNumber: phoneB, consentedAt: at(2), createdAt: at(2) },
    ]);
    await db.insert(privacyIncidentReportImages).values([
      { reportId: ids.first, fileId: files.first, sortOrder: 0 },
      { reportId: ids.second, fileId: files.second2, sortOrder: 1 },
      { reportId: ids.second, fileId: files.second1, sortOrder: 0 },
    ]);
  });

  afterAll(async () => {
    await db.delete(privacyIncidentReports).where(like(privacyIncidentReports.name, `${prefix}%`));
    await end();
  });

  it('목록은 최신순이고 캡처 수·같은 번호 제보 수·피해 내용 유무를 함께 준다', async () => {
    const page = await reader.list({ search: prefix });

    expect(page).toMatchObject({ total: 3, page: 1, limit: 50 });
    expect(page.data.map((row) => row.id)).toEqual([ids.other, ids.second, ids.first]);
    expect(page.data[1]).toMatchObject({
      name: `${prefix}김원장`,
      phoneNumber: phoneA,
      hasDamage: true,
      imageCount: 2,
      samePhoneCount: 2,
    });
    expect(page.data[2]).toMatchObject({ hasDamage: false, imageCount: 1, samePhoneCount: 2 });
    expect(page.data[0]).toMatchObject({ imageCount: 0, samePhoneCount: 1 });
  });

  it('번호는 표기가 달라도 숫자로 찾는다', async () => {
    const dashed = `${phoneA.slice(0, 3)}-${phoneA.slice(3, 7)}-${phoneA.slice(7)}`;

    const page = await reader.list({ search: dashed });

    expect(page.data.map((row) => row.id)).toEqual([ids.second, ids.first]);
  });

  it('검색어의 % 와 _ 는 글자 그대로 찾는다', async () => {
    expect((await reader.list({ search: `${prefix}100%_박` })).total).toBe(1);
    expect((await reader.list({ search: `${prefix}%원장` })).total).toBe(0);
  });

  it('피해 내용이 있는 제보만 거른다', async () => {
    const page = await reader.list({ search: prefix, hasDamage: true });

    expect(page.data.map((row) => row.id)).toEqual([ids.second]);
  });

  it('쪽을 나눈다', async () => {
    const page = await reader.list({ search: prefix, page: 2, limit: 2 });

    expect(page).toMatchObject({ total: 3, page: 2, limit: 2 });
    expect(page.data.map((row) => row.id)).toEqual([ids.first]);
  });

  it('상세는 캡처를 순서대로, 같은 번호의 다른 제보를 최신순으로 준다', async () => {
    const detail = await reader.findDetail(ids.first);

    expect(detail).toMatchObject({
      id: ids.first,
      userId: null,
      name: `${prefix}김원장`,
      phoneNumber: phoneA,
      damageDescription: null,
    });
    expect(detail.images).toEqual([{ fileId: files.first, sortOrder: 0 }]);
    expect(detail.samePhoneReports).toEqual([{ id: ids.second, createdAt: at(1), hasDamage: true }]);

    expect((await reader.findDetail(ids.second)).images.map((image) => image.fileId)).toEqual([
      files.second1,
      files.second2,
    ]);
  });

  it('없는 제보는 NotFoundError', async () => {
    await expect(reader.findDetail(randomUUID())).rejects.toBeInstanceOf(NotFoundError);
  });

  it('그 제보의 캡처만 통과시킨다', async () => {
    await expect(reader.assertImageOf(ids.second, files.second1)).resolves.toBeUndefined();
    // 다른 제보의 캡처 번호를 넣어도 열리지 않는다
    await expect(reader.assertImageOf(ids.first, files.second1)).rejects.toBeInstanceOf(NotFoundError);
    await expect(reader.assertImageOf(ids.first, randomUUID())).rejects.toBeInstanceOf(NotFoundError);
  });

  it('엑셀 행은 최신순이고 캡처 수를 싣는다', async () => {
    const rows = (await reader.exportRows()).filter((row) => row.name.startsWith(prefix));

    expect(rows.map((row) => [row.id, row.imageCount, row.damageDescription])).toEqual([
      [ids.other, 0, null],
      [ids.second, 2, '스팸 전화가 늘었습니다'],
      [ids.first, 1, null],
    ]);
  });
});
