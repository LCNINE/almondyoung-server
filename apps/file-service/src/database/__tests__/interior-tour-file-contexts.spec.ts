import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FILE_CONTEXTS } from '../default-file-contexts';

const PHOTO = {
  id: 'interior-tour-photo',
  mime: 'image/*',
  bytes: 10 * 1024 * 1024,
  prefix: 'interior/photos',
};

const MODEL = {
  id: 'interior-tour-model',
  mime: 'model/gltf-binary',
  bytes: 30 * 1024 * 1024,
  prefix: 'interior/models',
};

function migrationSql(): string {
  const dir = join(__dirname, '..', '..', '..', 'drizzle');
  const file = readdirSync(dir).find((name) => name.endsWith('_add-interior-tour-contexts.sql'));

  return file ? readFileSync(join(dir, file), 'utf8') : '';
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

  it.each([PHOTO, MODEL])('provisions $id in the migration with the same values', (expected) => {
    const sql = migrationSql();

    expect(sql).toContain(`'${expected.id}'`);
    expect(sql).toContain(`'["${expected.mime}"]'::jsonb`);
    expect(sql).toContain(String(expected.bytes));
    expect(sql).toContain(`'${expected.prefix}'`);
    expect(sql).toContain('ON CONFLICT ("id") DO UPDATE');
  });
});
