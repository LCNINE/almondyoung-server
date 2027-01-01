/**
 * «주문 미접수 안내 (무통장)» 메일의 템플릿과 이벤트 연결만 등록한다(#1937).
 * 라이브에서는 참조 시드 전체(`db:seed:ref`)를 돌리지 않으므로 이 두 행만 따로 넣는다.
 * 이미 있으면 건드리지 않는다. 기본은 dry-run, `--apply` 를 줘야 쓴다.
 *
 * 사용법 (deployments/lcnine/services 에서):
 *   npx sst shell --stage live -- npx tsx ../../../scripts/ops/register-bank-transfer-rejected-notice.ts [--apply]
 * 로컬:
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/notification npx tsx scripts/ops/register-bank-transfer-rejected-notice.ts --apply
 */
import postgres from 'postgres';
import {
  BANK_TRANSFER_REJECTED_EVENT as event,
  BANK_TRANSFER_REJECTED_TEMPLATE as template,
} from '../seeding/steps/notification.seed-step';

const APPLY = process.argv.includes('--apply');

async function conn() {
  if (process.env.DATABASE_URL) return postgres(process.env.DATABASE_URL, { max: 1 });
  const { createServiceConnection } = await import('../seeding/lib/db-connection');
  return createServiceConnection('notification', { max: 1 });
}

async function main(): Promise<void> {
  const db = await conn();
  try {
    const [found] = await db<{ template: boolean; event: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM templates WHERE template_key = ${template.templateKey}) AS template,
             EXISTS (SELECT 1 FROM notification_events WHERE event_key = ${event.eventKey}) AS event`;
    console.log(`템플릿 ${template.templateKey}: ${found.template ? '이미 있음' : '넣을 것'}`);
    console.log(`이벤트 ${event.eventKey}: ${found.event ? '이미 있음' : '넣을 것'}`);
    if (!APPLY) {
      console.log('dry-run — 반영하려면 --apply 를 붙이세요.');
      return;
    }

    // 이벤트가 템플릿을 가리키므로 템플릿이 먼저다. 중간에 멈추면 다시 돌리면 된다.
    if (!found.template) {
      await db`
        INSERT INTO templates (template_id, template_key, name, category, contents, default_contents, variables_schema, is_active)
        VALUES (${template.templateId}, ${template.templateKey}, ${template.name}, ${template.category}::notification_category,
                ${db.json(template.contents)}, ${db.json(template.contents)}, ${db.json(template.variablesSchema)}, true)`;
    }
    if (!found.event) {
      await db`
        INSERT INTO notification_events (event_key, name, description, template_key, category, default_channels, priority, is_active)
        VALUES (${event.eventKey}, ${event.name}, ${event.description}, ${event.templateKey}, ${event.category}::notification_category,
                ${db.json(event.defaultChannels)}, ${event.priority}::notification_priority, true)`;
    }
    console.log('반영함');
  } finally {
    await db.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
