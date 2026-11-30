import { existsSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';
import * as ts from 'typescript';
import { codeWithoutComments, collectTsFiles } from '../../inventory/arch-spec.helpers';

/**
 * 재고 배정 배선 가드 (설계 §5 «새 가드») — 입력이 바뀌는 자리마다 맞추기(settle)를 지나는 배선이 다시 풀리지 않게 지킨다.
 * 범위는 `apps/core/src` 전체(스펙·`__support__`·`__fixtures__` 제외).
 *
 * 1. `stock_reservations` 에 쓰는 파일은 셋뿐이다 — 맞추기, 출고 소모·회수 복원(RSV), 옛 출고주문 대상 행의 야간 좀비 정리.
 * 2. 상자 커널(`openShipment`·`editShipmentManifest`, `from`·`to` 에 `'draft'` 가 든 `transitionShipments`)을 부르는 자리는
 *    맞추기를 지나거나 `// allocation-settle: <까닭>` 마커를 단다. 입점사 상자만 다루는 파일(`supplier-shipment/supplier-*.ts`)은
 *    마커로 «우리 재고를 쓰지 않는다»를 적는다.
 * 3. 판매 가능 수량을 다시 세는 자리(`recalculateAndPublishForSku`·`recalculateSellableForSku`)는 배정도 맞추거나 마커를 단다
 *    (설계 §5: 판매 가능 수량을 다시 세는 곳이면 배정도 다시 센다). `fulfillment_order_items` 에 INSERT 하는 파일은
 *    `tierForNewItem` 을 import 하거나 그 INSERT 에 마커를 단다(새 항목의 순위, 설계 §3).
 *
 * 규칙 2·3 은 파일이 아니라 **호출 지점마다** 본다. 한 호출은 다음 가운데 하나면 통과한다:
 *  - 그 호출의 시작 줄 또는 그 위 세 줄 안에 마커가 있다
 *  - 그 호출을 품은 맨 바깥 함수(클래스 메서드·최상위 함수)의 바로 위 주석에 마커가 있다
 *  - 그 맨 바깥 함수 본문에 맞추기 호출이 있다 — `<…settler…>.settle(`·`.settleAfterLedger(`, 또는 같은 파일에서
 *    맞추기 호출을 직접 품은 메서드를 `this.<메서드>(` 로 부른다(한 단계만)
 * 마커는 원문(주석)에서, 호출은 구문 트리에서 찾는다 — 설명문에 적힌 이름이 호출로 잡히지 않는다.
 *
 * 알려진 한계(잡지 못한다):
 * - 맞추기가 «그 키를» 맞추는지, 모든 갈래에서 도는지는 보지 않는다 — 같은 함수 안에 호출이 있다는 것만 본다
 * - 같은 파일의 메서드를 거친 맞추기는 한 단계만 따라간다. 다른 파일의 함수를 거친 맞추기는 마커가 필요하다
 * - 커널 함수를 감싼 함수(예: `supplier-manifest.ts`)는 감싼 자리만 본다 — 그 감싼 함수의 호출자는 보지 않는다
 * - 커널 함수를 변수에 담아 부르거나 `wmsTables['stockReservations']` 처럼 대괄호로 고르는 우회
 * - 규칙 1 의 raw SQL 은 문자열 안의 테이블 이름만 본다 — `sql.raw` 조립·템플릿 보간한 테이블 이름은 못 본다
 * - `transitionShipments` 의 `from`·`to` 가 정적으로 풀리지 않으면(변수) `'draft'` 가 들 수 있는 것으로 친다(넓게 잡는다)
 */
const SRC = join(__dirname, '../../..');
const KERNEL_DIR = `modules${sep}fulfillment${sep}shipment${sep}`;
const MARKER = /\/\/\s*allocation-settle:\s*\S/;
const SUPPLIER_MARKER_TEXT = '우리 재고를 쓰지 않는다';
const SUPPLIER_ONLY_FILE = /modules\/fulfillment\/supplier-shipment\/supplier-[^/]*\.ts$/;

/** 규칙 1 — 예약 행을 써도 되는 파일과 그 까닭 */
const RESERVATION_WRITERS: Record<string, string> = {
  'modules/fulfillment/stock-allocation/allocation-settler.ts':
    '맞추기 — draft 상자 줄의 예약 행을 고치는 유일한 길(설계 §4)',
  'modules/fulfillment/services/shipment-reservation.service.ts':
    '출고 소모(consumeForDispatch)·회수 복원(restoreForRecall) — 작업 중인 상자의 고정분이라 맞추기의 대상이 아니다(설계 §4 예외)',
  'modules/inventory/shared/services/unified-reservation.service.ts':
    '옛 출고주문 대상(FULFILLMENT_ORDER) 행만 푸는 야간 좀비 정리(releaseReservation) — 상자 줄 예약은 거절한다',
};

/** 규칙 3 — 판매 가능 수량을 다시 세도 맞추기를 따로 지나지 않는 파일과 그 까닭 */
const SELLABLE_WITHOUT_SETTLE: Record<string, string> = {
  'modules/fulfillment/stock-allocation/allocation-settler.ts': '맞추기 자신 — 다시 세는 것이 맞추기의 끝걸음이다',
};

const SKIP_DIRS = [`${sep}__support__${sep}`, `${sep}__fixtures__${sep}`];

function productionFiles(): string[] {
  return collectTsFiles(SRC).filter((file) => !SKIP_DIRS.some((dir) => file.includes(dir)));
}

const relOf = (file: string) => relative(SRC, file).split(sep).join('/');

// ── 규칙 1: 예약 행 쓰기 ───────────────────────────────────────────────

/** 주석을 뺀 코드에서 `stock_reservations` 에 쓰는 자리를 찾는다(별칭·여러 줄 호출·raw SQL 포함). */
function findReservationWrites(code: string): string[] {
  const aliases = ['stockReservations'];
  for (const match of code.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:\w+\.)?stockReservations\s*;/g))
    aliases.push(match[1]);
  for (const match of code.matchAll(/\{([^{}]*)\}\s*=\s*\w+/g)) {
    for (const entry of match[1].split(',')) {
      const binding = /^\s*stockReservations\s*(?::\s*(\w+))?\s*$/.exec(entry);
      if (binding) aliases.push(binding[1] ?? 'stockReservations');
    }
  }
  const table = `(?:\\w+\\.)?(?:${[...new Set(aliases)].join('|')})\\b`;
  const patterns = [
    new RegExp(`\\.(?:insert|update|delete)\\(\\s*${table}`, 'g'),
    /\b(?:update|insert\s+into|delete\s+from)\s+(?:only\s+)?(?:"?public"?\s*\.\s*)?"?stock_reservations\b/gi,
    /\b(?:update|insert\s+into|delete\s+from)\s+\$\{\s*(?:\w+\.)?stockReservations\s*\}/gi,
  ];
  return patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[0].replace(/\s+/g, ' ')));
}

// ── 규칙 2·3: 호출 지점마다 맞추기 또는 마커 ─────────────────────────────

const KERNEL_CALLS = ['openShipment', 'editShipmentManifest', 'transitionShipments'] as const;
const SELLABLE_CALLS = ['recalculateAndPublishForSku', 'recalculateSellableForSku'];

interface CallSite {
  rule: 'kernel' | 'sellable' | 'new-item';
  name: string;
  line: number;
  node: ts.Node;
}

/** 호출의 이름 — `f(` 는 f(가져온 이름이면 원래 이름), `x.f(` 는 f */
function calleeName(call: ts.CallExpression, importedAs: ReadonlyMap<string, string>): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return importedAs.get(callee.text) ?? callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

/** 가져온 이름 → 원래 이름(`import { openShipment as open }`) */
function importAliases(src: ts.SourceFile): Map<string, string> {
  const aliases = new Map<string, string>();
  src.forEachChild((node) => {
    if (!ts.isImportDeclaration(node)) return;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) return;
    for (const element of bindings.elements) {
      if (element.propertyName) aliases.set(element.name.text, element.propertyName.text);
    }
  });
  return aliases;
}

function stringsOf(node: ts.Expression): string[] | null {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isArrayLiteralExpression(node) && node.elements.every((element) => ts.isStringLiteralLike(element)))
    return node.elements.map((element) => (element as ts.StringLiteralLike).text);
  return null;
}

/** `transitionShipments(tx, { from, to })` 가 draft 에 들어가거나 나가는가 — 정적으로 안 풀리면 그렇다고 친다 */
function touchesDraft(call: ts.CallExpression): boolean {
  const arg = call.arguments[1];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return true;
  let resolved = 0;
  for (const prop of arg.properties) {
    if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
    if (prop.name.text !== 'from' && prop.name.text !== 'to') continue;
    const values = stringsOf(prop.initializer);
    if (values === null) return true;
    if (values.includes('draft')) return true;
    resolved += 1;
  }
  return resolved < 2;
}

/** `<x>.fulfillmentOrderItems` 또는 그 별칭(`const items = wmsTables.fulfillmentOrderItems`) */
function foiAliases(src: ts.SourceFile): Set<string> {
  const aliases = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isPropertyAccessExpression(node.initializer) &&
      node.initializer.name.text === 'fulfillmentOrderItems'
    )
      aliases.add(node.name.text);
    node.forEachChild(visit);
  };
  visit(src);
  return aliases;
}

function isFoiTable(node: ts.Expression | undefined, aliases: ReadonlySet<string>): boolean {
  if (!node) return false;
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'fulfillmentOrderItems';
  return ts.isIdentifier(node) && aliases.has(node.text);
}

const RAW_FOI_INSERT = /\binsert\s+into\s+"?fulfillment_order_items\b/i;

function callSitesOf(src: ts.SourceFile): CallSite[] {
  const importedAs = importAliases(src);
  const foi = foiAliases(src);
  const sites: CallSite[] = [];
  const lineOf = (node: ts.Node) => src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node, importedAs);
      if (name && (KERNEL_CALLS as readonly string[]).includes(name)) {
        if (name !== 'transitionShipments' || touchesDraft(node))
          sites.push({ rule: 'kernel', name, line: lineOf(node), node });
      }
      if (name && SELLABLE_CALLS.includes(name)) sites.push({ rule: 'sellable', name, line: lineOf(node), node });
      if (name === 'insert' && isFoiTable(node.arguments[0], foi))
        sites.push({ rule: 'new-item', name: 'insert(fulfillmentOrderItems)', line: lineOf(node), node });
    }
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      RAW_FOI_INSERT.test(node.text)
    )
      sites.push({ rule: 'new-item', name: 'insert into fulfillment_order_items', line: lineOf(node), node });
    node.forEachChild(visit);
  };
  visit(src);
  return sites;
}

function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isMethodDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

/** 그 노드를 품은 맨 바깥 함수 — 클래스 메서드나 최상위 함수. 최상위 변수에 담긴 함수면 그 변수 문장까지 올라간다(주석이 거기 붙는다) */
function outermostFunction(node: ts.Node): { fn: ts.FunctionLikeDeclaration; commentAnchor: ts.Node } | null {
  let found: ts.FunctionLikeDeclaration | null = null;
  for (let cur: ts.Node | undefined = node.parent; cur; cur = cur.parent) if (isFunctionLike(cur)) found = cur;
  if (!found) return null;
  let anchor: ts.Node = found;
  if (ts.isArrowFunction(found) || ts.isFunctionExpression(found)) {
    for (let cur: ts.Node | undefined = found.parent; cur && !ts.isSourceFile(cur); cur = cur.parent) {
      if (ts.isVariableStatement(cur) || ts.isPropertyDeclaration(cur)) anchor = cur;
    }
  }
  return { fn: found, commentAnchor: anchor };
}

/** 맞추기를 직접 부르는가 — `<…settler…>.settle(` · `.settleAfterLedger(` */
function isDirectSettleCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const { name, expression: receiver } = node.expression;
  if (name.text === 'settleAfterLedger') return true;
  return name.text === 'settle' && /settler/i.test(receiver.getText());
}

function contains(node: ts.Node, predicate: (child: ts.Node) => boolean): boolean {
  let hit = false;
  const visit = (child: ts.Node): void => {
    if (hit) return;
    if (predicate(child)) hit = true;
    else child.forEachChild(visit);
  };
  node.forEachChild(visit);
  return hit;
}

/** 같은 파일의 메서드 가운데 맞추기 호출을 직접 품은 것의 이름 */
function settlingMethods(src: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && contains(node, isDirectSettleCall))
      names.add(node.name.text);
    node.forEachChild(visit);
  };
  visit(src);
  return names;
}

function settles(fn: ts.Node, settling: ReadonlySet<string>): boolean {
  return contains(
    fn,
    (node) =>
      isDirectSettleCall(node) ||
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        settling.has(node.expression.name.text)),
  );
}

function leadingCommentsOf(text: string, node: ts.Node): string {
  return (ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []).map((r) => text.slice(r.pos, r.end)).join('\n');
}

/** 그 호출에 붙은 마커 글 — 호출 줄·위 세 줄, 또는 맨 바깥 함수의 바로 위 주석 */
function markerFor(text: string, lines: readonly string[], site: CallSite): string | null {
  for (let line = site.line; line >= Math.max(1, site.line - 3); line -= 1) {
    if (MARKER.test(lines[line - 1])) return lines[line - 1];
  }
  const outer = outermostFunction(site.node);
  if (!outer) return null;
  const leading = leadingCommentsOf(text, outer.commentAnchor);
  return MARKER.test(leading) ? leading : null;
}

/** 규칙 2·3 의 위반. `path` 는 `apps/core/src` 기준 상대 경로(`/`). */
function findWiringViolations(path: string, text: string): string[] {
  if (path.startsWith(KERNEL_DIR.split(sep).join('/'))) return [];
  const src = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lines = text.split('\n');
  const settling = settlingMethods(src);
  const importsNewItemTier = src.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      /(^|\/)new-item-tier$/.test(statement.moduleSpecifier.text) &&
      /\btierForNewItem\b/.test(statement.getText(src)),
  );
  const supplierOnly = SUPPLIER_ONLY_FILE.test(path);
  const out: string[] = [];
  for (const site of callSitesOf(src)) {
    const where = `${path}:${site.line} ${site.name}`;
    const marker = markerFor(text, lines, site);
    if (site.rule === 'new-item') {
      if (!importsNewItemTier && !marker)
        out.push(`${where} — 새 항목인데 tierForNewItem 을 import 하지도 마커를 달지도 않았다`);
      continue;
    }
    if (site.rule === 'sellable' && SELLABLE_WITHOUT_SETTLE[path]) continue;
    if (supplierOnly && site.rule === 'kernel') {
      if (!marker?.includes(SUPPLIER_MARKER_TEXT))
        out.push(`${where} — 입점사 상자 파일은 «${SUPPLIER_MARKER_TEXT}» 마커를 단다`);
      continue;
    }
    if (marker) continue;
    const outer = outermostFunction(site.node);
    if (outer && settles(outer.fn, settling)) continue;
    out.push(
      site.rule === 'kernel'
        ? `${where} — 상자 커널을 부르고 맞추기를 지나지 않는다(마커도 없다)`
        : `${where} — 판매 가능 수량을 다시 세고 배정을 맞추지 않는다(마커도 없다)`,
    );
  }
  return out;
}

// ── 스펙 ───────────────────────────────────────────────────────────────

describe('재고 배정 배선 가드', () => {
  const files = productionFiles();

  it('걷기가 비어 있지 않다', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.map(relOf)).toEqual(
      expect.arrayContaining([
        ...Object.keys(RESERVATION_WRITERS),
        'modules/fulfillment/services/fulfillments.service.ts',
        'modules/inventory/core/repositories/stock-event.store.ts',
      ]),
    );
  });

  describe('규칙 1 — 예약 행을 쓰는 파일은 셋뿐이다', () => {
    it('맞추기·출고 소모와 회수 복원·옛 출고주문 행 정리 밖에서 stock_reservations 에 쓰지 않는다', () => {
      const writers = files
        .map((file) => ({
          path: relOf(file),
          writes: findReservationWrites(codeWithoutComments(readFileSync(file, 'utf8'))),
        }))
        .filter((entry) => entry.writes.length > 0);

      expect(writers.filter((entry) => !RESERVATION_WRITERS[entry.path])).toEqual([]);
      // 허용 목록이 낡지 않게 — 허용한 파일은 실제로 쓴다
      expect(writers.map((entry) => entry.path).sort()).toEqual(Object.keys(RESERVATION_WRITERS).sort());
    });

    it('규칙은 한 줄·여러 줄 호출, 별칭, 구조분해, raw SQL 을 찾고 주석·읽기는 넘긴다', () => {
      const source = [
        'await tx.insert(wmsTables.stockReservations).values(row);',
        'await tx',
        '  .update(',
        '    wmsTables.stockReservations,',
        '  ).set({ status });',
        'const reservations = wmsTables.stockReservations;',
        'await tx.delete(reservations).where(cond);',
        'const { stockReservations: rsv } = wmsTables;',
        'await tx.update(rsv).set({ quantity });',
        "await tx.execute(sql`UPDATE stock_reservations SET status = 'released'`);",
        'await tx.execute(sql`insert into "stock_reservations" (id) values (1)`);',
        'await tx.execute(sql`UPDATE ${wmsTables.stockReservations} SET quantity = 0`);',
        '// tx.update(wmsTables.stockReservations) 는 주석이라 넘긴다',
        'await tx.select().from(wmsTables.stockReservations);',
        'await tx.execute(sql`SELECT * FROM stock_reservations`);',
      ].join('\n');

      expect(findReservationWrites(codeWithoutComments(source))).toEqual([
        '.insert(wmsTables.stockReservations',
        '.update( wmsTables.stockReservations',
        '.delete(reservations',
        '.update(rsv',
        'UPDATE stock_reservations',
        'insert into "stock_reservations',
        'UPDATE ${wmsTables.stockReservations}',
      ]);
    });
  });

  describe('규칙 2·3 — 입력을 바꾸는 호출은 맞추기를 지나거나 마커를 단다', () => {
    it('상자 커널·판매 가능 수량 재계산·새 항목 INSERT 의 호출자가 맞추기를 지나거나 까닭을 적는다', () => {
      expect(files.flatMap((file) => findWiringViolations(relOf(file), readFileSync(file, 'utf8')))).toEqual([]);
    });

    it('규칙 2 — 마커 없이 맞추지 않는 커널 호출을 잡고, 맞추는 함수·마커·draft 밖 전이는 넘긴다', () => {
      const source = `
import { openShipment as open, transitionShipments } from '../shipment/shipment-lifecycle';
export class A {
  async opens(tx) {
    await open(tx, {}, []);
  }
  async opensAndSettles(tx) {
    await open(tx, {}, []);
    await this.allocationSettler.settle(keys, cause, tx);
  }
  async opensThenHelperSettles(tx) {
    await open(tx, {}, []);
    await this.settleBox(tx);
  }
  private async settleBox(tx) {
    await this.allocationSettler.settle(keys, cause, tx);
  }
  async marked(tx) {
    // allocation-settle: 까닭
    await transitionShipments(tx, { shipmentIds, from: ['draft'], to: 'planned' });
  }
  async otherSettle(tx) {
    await transitionShipments(tx, { shipmentIds, from: ['planned'], to: 'draft' });
    await this.printOrder.settle(lane, error);
  }
  async notDraft(tx) {
    await transitionShipments(tx, { shipmentIds, from: ['shipped'], to: 'delivered' });
  }
  async unknownFrom(tx) {
    await transitionShipments(tx, { shipmentIds, from: [status], to: 'canceled' });
  }
  // allocation-settle: 메서드 위 마커는 그 메서드의 호출 전부를 덮는다
  async markedMethod(tx) {
    await transitionShipments(tx, { shipmentIds, from: ['draft'], to: 'canceled' });
  }
}`;

      expect(findWiringViolations('modules/fulfillment/x.ts', source)).toEqual([
        'modules/fulfillment/x.ts:5 openShipment — 상자 커널을 부르고 맞추기를 지나지 않는다(마커도 없다)',
        'modules/fulfillment/x.ts:23 transitionShipments — 상자 커널을 부르고 맞추기를 지나지 않는다(마커도 없다)',
        'modules/fulfillment/x.ts:30 transitionShipments — 상자 커널을 부르고 맞추기를 지나지 않는다(마커도 없다)',
      ]);
    });

    it('규칙 2 — 입점사 상자 파일은 «우리 재고를 쓰지 않는다» 마커만 받는다', () => {
      const source = [
        'export async function a(tx) {',
        '  // allocation-settle: 입점사 상자는 우리 재고를 쓰지 않는다',
        "  await transitionShipments(tx, { from: ['draft'], to: 'shipped' });",
        '  // allocation-settle: 다른 까닭',
        '  await editShipmentManifest(tx, {}, body);',
        '}',
      ].join('\n');

      expect(findWiringViolations('modules/fulfillment/supplier-shipment/supplier-x.ts', source)).toEqual([
        'modules/fulfillment/supplier-shipment/supplier-x.ts:5 editShipmentManifest — 입점사 상자 파일은 «우리 재고를 쓰지 않는다» 마커를 단다',
      ]);
    });

    it('규칙 3 — 판매 가능 수량만 다시 세는 호출과 순위 없는 새 항목 INSERT 를 잡는다', () => {
      const source = `
export class B {
  async ledger(tx) {
    await this.stockAllocation.settleAfterLedger(keys, id, tx);
    await this.sellable.recalculateAndPublishForSku(skuId, tx);
  }
  async bare(tx) {
    await this.unified.recalculateSellableForSku(skuId, tx);
  }
  async items(tx) {
    const items = wmsTables.fulfillmentOrderItems;
    await tx.insert(items).values(rows);
    await tx.execute(sql\`INSERT INTO fulfillment_order_items (id) VALUES (1)\`);
    // allocation-settle: 새 주문의 항목은 보통
    await tx.insert(wmsTables.fulfillmentOrderItems).values(rows);
  }
}`;

      expect(findWiringViolations('modules/fulfillment/y.ts', source)).toEqual([
        'modules/fulfillment/y.ts:8 recalculateSellableForSku — 판매 가능 수량을 다시 세고 배정을 맞추지 않는다(마커도 없다)',
        'modules/fulfillment/y.ts:12 insert(fulfillmentOrderItems) — 새 항목인데 tierForNewItem 을 import 하지도 마커를 달지도 않았다',
        'modules/fulfillment/y.ts:13 insert into fulfillment_order_items — 새 항목인데 tierForNewItem 을 import 하지도 마커를 달지도 않았다',
      ]);
      expect(
        findWiringViolations(
          'modules/fulfillment/y.ts',
          `import { tierForNewItem } from '../stock-allocation/new-item-tier';\n${source}`,
        ).filter((violation) => violation.includes('새 항목')),
      ).toEqual([]);
    });
  });

  describe('입고 직후 재시도는 없다 (설계 §11)', () => {
    it('그 구현·포트 파일이 남아 있지 않다', () => {
      for (const removed of [
        'modules/inventory/inbound/services/inbound-arrival-follow-up.ts',
        'modules/inventory/inbound/kernel/inbound-arrival-reservations.port.ts',
        'modules/fulfillment/stock-removal/arrival-reservation-retry.ts',
      ]) {
        expect(existsSync(join(SRC, removed))).toBe(false);
      }
    });

    it('afterArrival·retryForSkus 를 부르는 코드가 없다', () => {
      const callers = collectTsFiles(SRC)
        .filter((file) => /\bafterArrival\(|\bretryForSkus\(/.test(codeWithoutComments(readFileSync(file, 'utf8'))))
        .map(relOf);

      expect(callers).toEqual([]);
    });
  });
});
