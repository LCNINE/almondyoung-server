import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FILE_CONTEXTS } from '../default-file-contexts';

const PHOTO = {
  id: 'interior-tour-photo',
  mime: 'image/*',
  bytes: 10 * 1024 * 1024,
  provisionedBytes: 10 * 1024 * 1024,
  prefix: 'interior/photos',
};

const MODEL = {
  id: 'interior-tour-model',
  mime: 'model/gltf-binary',
  bytes: 100 * 1024 * 1024,
  provisionedBytes: 30 * 1024 * 1024,
  prefix: 'interior/models',
};

const SITE = {
  id: 'interior-tour-site',
  bytes: 100 * 1024 * 1024,
  prefix: 'interior/site-archives',
};

function siteMigrationSql(): string {
  const dir = join(__dirname, '..', '..', '..', 'drizzle');
  const file = readdirSync(dir).find((name) => name.endsWith('_add-interior-tour-site-context.sql'));

  return file ? readFileSync(join(dir, file), 'utf8') : '';
}

function migrationSql(): string {
  const dir = join(__dirname, '..', '..', '..', 'drizzle');
  const file = readdirSync(dir).find((name) => name.endsWith('_add-interior-tour-contexts.sql'));

  return file ? readFileSync(join(dir, file), 'utf8') : '';
}

function raiseSql(): string {
  const dir = join(__dirname, '..', '..', '..', 'drizzle');
  const file = readdirSync(dir).find((name) => name.endsWith('_raise-interior-tour-model-limit.sql'));

  return file ? readFileSync(join(dir, file), 'utf8') : '';
}

function valueRows(sql: string): string[] {
  const values = sql.split(/\bVALUES\b/)[1]?.split(/\bON CONFLICT\b/)[0] ?? '';

  return values
    .trim()
    .replace(/^\(/, '')
    .replace(/\)$/, '')
    .split(/\)\s*,\s*\(/)
    .map((row) => row.replace(/\s+/g, ' ').trim());
}

describe('interior tour file contexts', () => {
  it.each([PHOTO, MODEL])('seeds $id as a public-only context', (expected) => {
    expect(FILE_CONTEXTS.find((context) => context.id === expected.id)).toMatchObject({
      allowPublic: true,
      allowPrivate: false,
      allowedMimeTypes: [expected.mime],
      maxFileSize: expected.bytes,
      pathPrefix: expected.prefix,
      isActive: true,
    });
  });

  it.each([PHOTO, MODEL])('provisions $id in the migration as one row with the same values', (expected) => {
    const rows = valueRows(migrationSql()).filter((row) => row.startsWith(`'${expected.id}',`));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(
      new RegExp(
        `^'${expected.id}', '[^']*', '[^']*', true, false, '\\["${expected.mime.replace('*', '\\*')}"\\]'::jsonb, ${expected.provisionedBytes}, '${expected.prefix}', true$`,
      ),
    );
  });

  it('upserts on id', () => {
    expect(migrationSql()).toContain('ON CONFLICT ("id") DO UPDATE');
  });

  it('raises the model limit to the seeded value in a later migration', () => {
    expect(raiseSql()).toContain(`"max_file_size" = ${MODEL.bytes}`);
    expect(raiseSql()).toContain(`"id" = '${MODEL.id}'`);
  });

  it('interior-tour-site 를 zip 만 받는 공개 전용 컨텍스트로 시드한다', () => {
    expect(FILE_CONTEXTS.find((context) => context.id === SITE.id)).toMatchObject({
      allowPublic: true,
      allowPrivate: false,
      allowedMimeTypes: ['application/zip', 'application/x-zip-compressed'],
      maxFileSize: SITE.bytes,
      pathPrefix: SITE.prefix,
      isActive: true,
    });
  });

  it('interior-tour-site 마이그가 같은 값을 한 행으로 담고 id 로 upsert 한다', () => {
    const rows = valueRows(siteMigrationSql()).filter((row) => row.startsWith(`'${SITE.id}',`));

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(
      new RegExp(
        `^'${SITE.id}', '[^']*', '[^']*', true, false, '\\["application/zip", ?"application/x-zip-compressed"\\]'::jsonb, ${SITE.bytes}, '${SITE.prefix}', true$`,
      ),
    );
    expect(siteMigrationSql()).toContain('ON CONFLICT ("id") DO UPDATE');
  });
});
