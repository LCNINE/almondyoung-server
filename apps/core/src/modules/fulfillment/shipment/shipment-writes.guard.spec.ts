import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';

/**
 * K2 — 상자(shipments)의 상태와 구성(shipment_lines)을 쓰는 길은 커널(`modules/fulfillment/shipment/`)의 전이 함수와
 * 구성 편집의 문 하나뿐이다. 호출자가 `tx.update(shipments).set({ status })` 를 직접 쓰기 시작하면 (1) 전이표 검증,
 * (2) 재개봉 리셋·버전 증가 규칙, (3) 커스터디·송장 가드 순서가 다시 호출자마다 복사되어 갈린다.
 * 이 가드는 «커널 밖에서 상자를 insert·delete 하거나, 허용 목록 밖의 키를 update 하거나, 별칭(update·insert·delete 인자로 쓰이거나 export 되는 것)·raw SQL 로 우회하는 곳이
 * 없다»를 지킨다. 허용 목록은 파일 경로 단위다 — 예약 버전·출입 비밀번호 비움·검수 흔적처럼 상태가 아닌 부수 필드만 연다.
 * raw SQL 의 예외는 하나다 — RSV 가 줄 reserved_qty 투영을 여러 줄 한 문장으로 쓰는 `UPDATE shipment_lines SET reserved_qty = v.qty FROM (VALUES …)` 한 꼴.
 * 커널의 생성 도구 `insertShipment`·`insertShipmentLine`(shipment-lifecycle.ts)은 커널 폴더 밖에서 import(재export 포함)하면 위반이다.
 * 다른 export(`openShipment` 등)는 허용한다.
 * 알려진 한계(잡지 못한다):
 * - 범위는 `apps/core/src` 뿐이다 — `scripts/` 운영 스크립트(예: `scripts/sellmate/close-shipped-shipments.ts`)의 raw SQL 은 보지 않는다
 * - 매개변수로 테이블을 받는 헬퍼
 * - `wmsTables['shipments']` 같은 대괄호 접근
 * - 스코프를 무시한 이름 매칭(같은 이름의 다른 식별자도 별칭으로 본다)
 * - 템플릿 보간으로 만든 테이블명
 * - `sql.raw` 로 조립한 SQL
 * - 구조분해한 tx 의 별칭 호출
 */
const ROOT = join(__dirname, '../../../../../..');
const SRC = join(ROOT, 'apps/core/src');
const MODULES = 'apps/core/src/modules/';
const KERNEL = 'apps/core/src/modules/fulfillment/shipment/';

const RESERVATION = 'fulfillment/services/shipment-reservation.service.ts';
const DISPATCH = 'fulfillment/services/shipment-dispatch.service.ts';
const BOX_ALLOCATION = 'fulfillment/services/box-allocation.manager.ts';
const TRACKING = 'fulfillment/services/shipment-delivery-tracking.service.ts';
const PASSWORD_CLEANER = 'sales-order/services/entrance-password-cleaner.ts';

// 줄 reserved_qty 투영을 여러 줄 한 문장으로 쓰는 RSV 의 `UPDATE … FROM (VALUES …)` 한 꼴만 허용한다(위 LINES_KEYS.reservedQty 와 같은 칸).
const RESERVED_QTY_BULK_SQL = /^\s*update\s+shipment_lines\s+set\s+reserved_qty\s*=\s*v\.qty\s+from\s+\(values\s*$/i;

const RAW_SQL = /\b(update|insert\s+into|delete\s+from)\s+(only\s+)?(("?public"?\s*\.\s*)?)"?shipment(s|_lines)\b/i;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__support__' ? [] : walk(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

type Table = 'shipments' | 'shipmentLines';
type Aliases = Map<string, Table>;

function tableOf(node: ts.Expression | undefined, aliases: Aliases): Table | null {
  if (!node) return null;
  let cur = node;
  while (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isNonNullExpression(cur))
    cur = cur.expression;
  if (ts.isPropertyAccessExpression(cur)) {
    if (cur.name.text === 'shipments') return 'shipments';
    if (cur.name.text === 'shipmentLines') return 'shipmentLines';
  }
  if (ts.isIdentifier(cur)) return aliases.get(cur.text) ?? null;
  return null;
}

/** 파일 안에서 `<x>.shipments`·`<x>.shipmentLines` 로 초기화된 식별자(구조분해 포함). 선언 자체는 위반이 아니다. */
function collectAliases(src: ts.SourceFile): Aliases {
  const aliases: Aliases = new Map();
  const visit = (node: ts.Node): void => {
    // 테이블을 직접 import 한 로컬 식별자(`import { shipments as s }` 포함). import 자체는 읽기에 쓸 수 있어 위반이 아니다.
    if (ts.isImportSpecifier(node)) {
      const imported = (node.propertyName ?? node.name).text;
      if (imported === 'shipments' || imported === 'shipmentLines') aliases.set(node.name.text, imported);
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name)) {
        const table = tableOf(node.initializer, new Map());
        if (table) aliases.set(node.name.text, table);
      } else if (
        ts.isObjectBindingPattern(node.name) &&
        (ts.isIdentifier(node.initializer) || ts.isPropertyAccessExpression(node.initializer))
      ) {
        for (const el of node.name.elements) {
          const key = (el.propertyName ?? el.name).getText(src);
          if ((key === 'shipments' || key === 'shipmentLines') && ts.isIdentifier(el.name))
            aliases.set(el.name.text, key);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(src);
  return aliases;
}

const KERNEL_ONLY_TOOLS = ['insertShipment', 'insertShipmentLine'];

function callName(node: ts.CallExpression): string | null {
  return ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : null;
}

/** 키 → 허용 파일(모듈 기준 상대 경로). */
type Allow = Record<string, string[]>;
const SUPPLIER_DIR = 'fulfillment/supplier-shipment/';
const SHIPMENTS_KEYS: Allow = { reservationVersion: [RESERVATION] };
/** 입점사 폴더(prefix) 파일에만 여는 키 — 입점사 전용 칸이라 창고 흐름은 쓰지 않는다 */
const SUPPLIER_DIR_SHIPMENTS_KEYS = ['supplierHandoffId'];
const SUPPLIER_DIR_LINES_KEYS = ['unfulfillableReason', 'unfulfillableReportedAt', 'unfulfillableReportedBy'];
// 줄 reserved_qty 는 확정 예약 합의 투영이다. 예약 행을 고치는 것은 재고 배정 맞추기(stock-allocation/allocation-settler.ts)지만
// 투영은 맞추기가 RSV(recompute·syncReservationProjection)를 불러 쓴다 — 그래서 허용 파일은 RSV 하나 그대로다.
// 예약 행 자체를 누가 쓰는지는 stock-allocation/allocation-wiring.guard.spec.ts 의 규칙 1 이 지킨다.
const LINES_KEYS: Allow = {
  reservedQty: [RESERVATION],
  lineVersion: [RESERVATION, DISPATCH, BOX_ALLOCATION],
  inspectedQty: [DISPATCH, BOX_ALLOCATION],
  forced: [DISPATCH, BOX_ALLOCATION],
};

function checkSet(table: Table, arg: ts.Expression | undefined, rel: string, where: string, out: string[]): void {
  if (!arg) return;
  let patch = arg;
  while (ts.isParenthesizedExpression(patch) || ts.isAsExpression(patch) || ts.isSatisfiesExpression(patch)) {
    patch = patch.expression;
  }
  if (!ts.isObjectLiteralExpression(patch)) {
    out.push(`${where} — ${table} update 의 set 이 객체 리터럴이 아니다`);
    return;
  }
  for (const p of patch.properties) {
    if (ts.isSpreadAssignment(p)) {
      out.push(`${where} — ${table} update 의 set 에 스프레드가 있다`);
      continue;
    }
    const name = p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null;
    if (name === null) {
      out.push(`${where} — ${table} update 의 키가 정적으로 풀리지 않는다`);
      continue;
    }
    if (table === 'shipments') {
      if (name === 'lastUpdated') continue;
      if (name === 'entrancePassword') {
        const isNull = ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.NullKeyword;
        if (isNull && [TRACKING, PASSWORD_CLEANER].includes(rel)) continue;
        out.push(`${where} — shipments.entrancePassword 는 null 로만, 허용 파일에서만 쓴다`);
        continue;
      }
      if (
        !(SHIPMENTS_KEYS[name] ?? []).includes(rel) &&
        !(rel.startsWith(SUPPLIER_DIR) && SUPPLIER_DIR_SHIPMENTS_KEYS.includes(name))
      )
        out.push(`${where} — shipments.${name} 를 커널 밖에서 쓴다`);
    } else if (
      !(LINES_KEYS[name] ?? []).includes(rel) &&
      !(rel.startsWith(SUPPLIER_DIR) && SUPPLIER_DIR_LINES_KEYS.includes(name))
    ) {
      out.push(`${where} — shipmentLines.${name} 를 이 파일에서 쓴다`);
    }
  }
}

function violationsIn(path: string): string[] {
  const rel = relative(join(ROOT, MODULES), path);
  const file = relative(ROOT, path);
  const src = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const aliases = collectAliases(src);
  const at = (node: ts.Node) => `${file}:${src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1}`;

  const visit = (node: ts.Node): void => {
    // 커널의 생성 도구는 커널 밖에서 import·재export 할 수 없다(걷기 대상은 이미 커널 밖 파일뿐이다).
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier) &&
      /(^|\/)shipment-lifecycle$/.test(node.moduleSpecifier.text)
    ) {
      const clause = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      if (clause && (ts.isNamedImports(clause) || ts.isNamedExports(clause))) {
        for (const el of clause.elements) {
          const imported = (el.propertyName ?? el.name).text;
          if (KERNEL_ONLY_TOOLS.includes(imported)) out.push(`${at(el)} — 커널 전용 ${imported} 를 밖에서 가져온다`);
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const name = callName(node);
      const table = tableOf(node.arguments[0], aliases);
      if ((name === 'insert' || name === 'delete') && table) {
        out.push(`${at(node)} — ${table} 를 ${name} 한다`);
      }
      if (name === 'update' && table) {
        const parent = node.parent;
        const setCall = ts.isPropertyAccessExpression(parent) && parent.name.text === 'set' ? parent.parent : null;
        if (setCall && ts.isCallExpression(setCall)) checkSet(table, setCall.arguments[0], rel, at(node), out);
        else out.push(`${at(node)} — ${table} update 뒤에 곧바로 .set(...) 이 오지 않는다`);
      }
    }
    // 별칭을 export 하면 파일 경계를 넘어 쓰인다 — 넘어간 쪽은 해석하지 않으므로 닫힌 쪽으로 위반.
    if (
      ts.isVariableStatement(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      node.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && aliases.has(d.name.text))
    ) {
      out.push(`${at(node)} — 상자 테이블 별칭을 export 한다`);
    }
    if (ts.isExportSpecifier(node) && aliases.has((node.propertyName ?? node.name).text)) {
      out.push(`${at(node)} — 상자 테이블 별칭을 export 한다`);
    }
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression) && aliases.has(node.expression.text)) {
      out.push(`${at(node)} — 상자 테이블 별칭을 export 한다`);
    }
    const text =
      ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
        ? node.text
        : null;
    if (text !== null && RAW_SQL.test(text) && !(rel === RESERVATION && RESERVED_QTY_BULK_SQL.test(text)))
      out.push(`${at(node)} — raw SQL 로 상자를 쓴다`);
    node.forEachChild(visit);
  };
  visit(src);
  return out;
}

describe('K2 상자 쓰기 우회 금지', () => {
  const files = walk(SRC).filter((path) => !relative(ROOT, path).startsWith(KERNEL));

  it('걷기가 비어 있지 않다', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((path) => path.endsWith('shipment-dispatch.service.ts'))).toBe(true);
  });

  it('커널 밖에서 상자의 상태·구성을 직접 쓰는 곳이 없다', () => {
    expect(files.flatMap(violationsIn).sort()).toEqual([]);
  });
});
