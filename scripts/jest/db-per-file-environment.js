const { readFileSync } = require('node:fs');
const { TestEnvironment } = require('jest-environment-node');
const postgres = require('postgres');

/**
 * 스펙 파일마다 마이그레이션이 끝난 새 DB 를 하나씩 준다. 파일끼리 데이터를 보지 못하므로 동시에 돌려도 되고,
 * 다른 스펙이 남긴 행 때문에 빨개지지 않는다. `scripts/test/db-tests.sh` 가 템플릿을 만들고 이 환경으로 jest 를 부른다.
 *
 * 스펙이 `bulk_stage4_scratch` 처럼 전용 DB 이름을 적어 두었으면 그 이름으로 만든다(그 스펙은 이름이 다르면 거절한다).
 * 이름을 안 적은 스펙의 DB 도 `scratch_` 로 시작한다 — 버려도 되는 DB 인지 이름으로 확인하는 스펙이 있다.
 * `OTHER_DATABASE_URL` 을 읽는 스펙(다른 테넌트 DB 를 보지 않는지 본다)에는 새 DB 를 하나 더 준다.
 */
module.exports = class DbPerFileEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.testPath = context.testPath;
  }

  async setup() {
    await super.setup();
    const template = new URL(process.env.DB_TEMPLATE_URL);
    const admin = new URL(template);
    admin.pathname = '/postgres';
    this.admin = postgres(admin.toString(), { max: 1, onnotice: () => {} });

    const source = readFileSync(this.testPath, 'utf8');
    const templateName = template.pathname.slice(1);
    const unique = `scratch_${process.pid}_${Date.now().toString(36)}`;
    const declared = /\b[a-z]\w*_scratch\b/.exec(source)?.[0];
    this.databases = [];

    const give = async (variable, name, fallback) => {
      const database = await this.create(name, fallback, templateName);
      this.databases.push(database);
      template.pathname = `/${database}`;
      this.global.process.env[variable] = template.toString();
    };
    await give('DATABASE_URL', declared ?? unique, `${declared ?? 'x'}_${unique}`);
    if (source.includes('OTHER_DATABASE_URL')) await give('OTHER_DATABASE_URL', `${unique}_other`);
  }

  async create(name, fallback, template) {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.admin.unsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
        return name;
      } catch (error) {
        // 같은 전용 이름을 쓰는 다른 파일이 지금 돌고 있다
        if (error.code === '42P04' && name !== fallback) name = fallback;
        // 다른 워커가 같은 템플릿을 복사하는 중이다
        else if (error.code === '55006' && attempt < 50) await new Promise((resolve) => setTimeout(resolve, 200));
        else throw error;
      }
    }
  }

  async teardown() {
    for (const database of this.databases ?? []) {
      await this.admin.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    }
    await this.admin?.end();
    await super.teardown();
  }
};
