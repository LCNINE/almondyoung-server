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
 * 3. 판매 가능 수량을 다시 세는 자리(`recalculateAndPublishForSku`·`recalculateSellableForSku`, 그리고 그것을 부르는 통로
 *    `finalizeDispatchConsumption`·`finalizeRecallRestoration`)는 배정도 맞추거나 마커를 단다
 *    (설계 §5: 판매 가능 수량을 다시 세는 곳이면 배정도 다시 센다). `fulfillment_order_items` 에 INSERT 하는 파일은
 *    `tierForNewItem` 을 import 하거나 그 INSERT 에 마커를 단다(새 항목의 순위, 설계 §3).
 * 4. `allocation_tier` 를 바꾸는(`.set({ allocationTier … })`·raw `SET … allocation_tier =`) 파일은 순위 명령
 *    (`allocation-tier.manager.ts`)과, 죽었던 항목을 되살리며 새 항목 규칙을 다시 적용하는 상자 고치기(`draft-box-amender.ts`)뿐이다 —
 *    순위를 바꾸고 맞추지 않는 길이 생기지 않게(설계 §5 «순위 → 새 순위 명령 하나»). 항목 INSERT 때 값을 주는 것은 규칙 3 이 본다.
 * 5. 잠금을 쥔 채 맞추는 `settleLocked(` 를 부르는 파일은 맞추기 자신과 순위 명령뿐이다 — `withAllocationLocks` 의 body 밖에서
 *    부르면 잠금 없이 예약 행을 쓴다(그 약속은 타입이 지키지 못한다).
 * 6. 상자를 미리 잠갔다는 표시(`allocationBoxesLockedByCaller`)를 쓰는 파일은 원장 저장소·입고 명령·입고 커널뿐이다 —
 *    표시를 단 원장 쓰기는 이벤트 머리의 상자 잠금을 건너뛰므로, 상자를 미리 잠그지 않은 길이 달면 잠금 순서가 깨진다.
 *
 * 규칙 2·3 은 파일이 아니라 **호출 지점마다** 본다. 한 호출은 다음 가운데 하나면 통과한다:
 *  - 그 호출의 시작 줄 또는 그 위 세 줄 안에 마커가 있다 — 그 줄이 호출을 품은 맨 바깥 함수 안일 때만(다른 함수의 마커는 안 먹는다)
 *  - 그 호출을 품은 맨 바깥 함수(클래스 메서드·최상위 함수)의 바로 위 주석에 마커가 있다
 *  - 그 맨 바깥 함수 본문에 맞추기 호출이 있다 — `<…settler…>.settle(`·`.settleAfterLedger(`, 또는 같은 파일에서
 *    맞추기 호출을 직접 품은 메서드를 `this.<메서드>(` 로 부른다(한 단계만)
 * 마커는 원문(주석)에서, 호출은 구문 트리에서 찾는다 — 설명문에 적힌 이름이 호출로 잡히지 않는다.
 *
 * 규칙 2·3 은 상자 커널을 정의하는 두 파일(`shipment/shipment-lifecycle.ts`·`shipment/shipment-manifest-edit.ts`)을 보지 않는다 —
 * 커널 자신이다. 커널 폴더의 다른 파일은 본다.
 *
 * 알려진 한계(잡지 못한다):
 * - 맞추기가 «그 키를» 맞추는지, 모든 갈래에서 도는지는 보지 않는다 — 같은 함수 안에 호출이 있다는 것만 본다
 * - 같은 파일의 메서드를 거친 맞추기는 한 단계만 따라간다. 다른 파일의 함수를 거친 맞추기는 마커가 필요하다
 * - 커널 함수를 감싼 함수(예: `supplier-manifest.ts`)는 감싼 자리만 본다 — 그 감싼 함수의 호출자는 보지 않는다
 * - 커널 함수를 변수에 담아 부르거나 `wmsTables['stockReservations']` 처럼 대괄호로 고르는 우회
 * - 규칙 1 의 raw SQL 은 문자열 안의 테이블 이름만 본다 — `sql.raw` 조립·템플릿 보간한 테이블 이름은 못 본다
 * - `transitionShipments` 의 `from`·`to` 가 정적으로 풀리지 않으면(변수) `'draft'` 가 들 수 있는 것으로 친다(넓게 잡는다)
 * - 규칙 4 는 `.set(` 의 첫 인자가 객체 리터럴일 때 그 안의 `allocationTier` 키만 본다 — 변수에 담아 넘긴 객체, raw SQL 의
 *   테이블 이름 보간 뒤에 갈라진 `SET`, `WHERE` 뒤의 비교는 보지 않는다
 * - 규칙 6 은 파일 단위다 — 허용한 파일 안에 표시를 다는 다른 호출이 생겨도 못 본다
 */
const SRC = join(__dirname, '../../..');
/** 상자 커널을 정의하는 파일 — 규칙 2·3 의 호출 검사에서 뺀다 */
const KERNEL_DEFINITION_FILES: ReadonlySet<string> = new Set([
  'modules/fulfillment/shipment/shipment-lifecycle.ts',
  'modules/fulfillment/shipment/shipment-manifest-edit.ts',
]);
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

/** 규칙 4 — 출고주문 항목의 순위를 바꿔도 되는 파일과 그 까닭 */
const TIER_WRITERS: Record<string, string> = {
  'modules/fulfillment/allocation-tier/allocation-tier.manager.ts':
    '순위 명령 — 같은 잠금 아래에서 순위를 쓰고 그 (창고, SKU)를 맞춘다(설계 §7)',
  'modules/fulfillment/draft-box/draft-box-amender.ts':
    '죽었던 항목(qty − 취소 = 0)을 되살릴 때 새 항목 규칙(`tierForNewItem`)을 다시 적용한다 — 줄 쓰기 끝에 그 (창고, SKU)를 맞춘다(설계 §3)',
};

/** 규칙 5 — `settleLocked(` 를 불러도 되는 파일과 그 까닭 */
const SETTLE_LOCKED_CALLERS: Record<string, string> = {
  'modules/fulfillment/stock-allocation/allocation-settler.ts':
    '맞추기 자신 — settle 이 withAllocationLocks body 에서 부른다',
  'modules/fulfillment/allocation-tier/allocation-tier.manager.ts':
    '순위 명령 — 토큰 확인·순위 쓰기와 같은 잠금 아래에서 맞춘다(withAllocationLocks body 안)',
};

/** 규칙 6 — `allocationBoxesLockedByCaller` 를 쓰는 파일과 그 까닭 */
const BOXES_LOCKED_BY_CALLER_USERS: Record<string, string> = {
  'modules/inventory/core/repositories/stock-event.store.ts':
    '표시가 있으면 이벤트 머리의 상자 잠금을 건너뛴다 — tx 없이는 던진다',
  'modules/inventory/core/services/inventory-command.service.ts': 'receive 의 입력을 createEvent 로 넘긴다',
  'modules/inventory/inbound/kernel/inbound-receipt.kernel.ts':
    'recordArrival 이 모든 줄의 상자를 한 번에 잠근 뒤 줄마다 표시를 달아 받는다',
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
  for (const match of code.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:[\w$]+\.)*stockReservations\s*;/g))
    aliases.push(match[1]);
  for (const match of code.matchAll(/\{([^{}]*)\}\s*=\s*\w+/g)) {
    for (const entry of match[1].split(',')) {
      const binding = /^\s*stockReservations\s*(?::\s*(\w+))?\s*$/.exec(entry);
      if (binding) aliases.push(binding[1] ?? 'stockReservations');
    }
  }
  const table = `(?:[\\w$]+\\.)*(?:${[...new Set(aliases)].join('|')})\\b`;
  const patterns = [
    new RegExp(`\\.(?:insert|update|delete)\\(\\s*${table}`, 'g'),
    /\b(?:update|insert\s+into|delete\s+from)\s+(?:only\s+)?(?:"?public"?\s*\.\s*)?"?stock_reservations\b/gi,
    /\b(?:update|insert\s+into|delete\s+from)\s+\$\{\s*(?:[\w$]+\.)*stockReservations\s*\}/gi,
  ];
  return patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[0].replace(/\s+/g, ' ')));
}

// ── 규칙 2·3: 호출 지점마다 맞추기 또는 마커 ─────────────────────────────

const KERNEL_CALLS = ['openShipment', 'editShipmentManifest', 'transitionShipments'] as const;
const SELLABLE_CALLS = [
  'recalculateAndPublishForSku',
  'recalculateSellableForSku',
  // 출고 소모·회수 복원의 끝걸음 — 안에서 판매 가능 수량을 다시 센다
  'finalizeDispatchConsumption',
  'finalizeRecallRestoration',
];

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

/**
 * 그 호출에 붙은 마커 글 — 호출 줄·위 세 줄(맨 바깥 함수 안의 줄만), 또는 맨 바깥 함수의 바로 위 주석.
 * 창이 함수 경계를 넘으면 바로 위 메서드의 마커가 다음 메서드 첫 줄의 호출을 덮는다 — 그래서 함수 시작 줄에서 멈춘다.
 */
function markerFor(text: string, lines: readonly string[], site: CallSite): string | null {
  const outer = outermostFunction(site.node);
  const src = site.node.getSourceFile();
  const floor = outer ? src.getLineAndCharacterOfPosition(outer.fn.getStart(src)).line + 1 : 1;
  for (let line = site.line; line >= Math.max(floor, site.line - 3); line -= 1) {
    if (MARKER.test(lines[line - 1])) return lines[line - 1];
  }
  if (!outer) return null;
  const leading = leadingCommentsOf(text, outer.commentAnchor);
  return MARKER.test(leading) ? leading : null;
}

/** 규칙 2·3 의 위반. `path` 는 `apps/core/src` 기준 상대 경로(`/`). */
function findWiringViolations(path: string, text: string): string[] {
  if (KERNEL_DEFINITION_FILES.has(path)) return [];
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

// ── 규칙 4: 순위 쓰기 ─────────────────────────────────────────────────

/** raw SQL 의 `SET … allocation_tier =` — `WHERE` 뒤의 비교는 넘긴다 */
const RAW_TIER_SET = /\bset\b(?:(?!\bwhere\b)[^;])*?\ballocation_tier"?\s*=/i;

/** `allocation_tier` 를 바꾸는 자리 — `.set({ allocationTier … })`(구문 트리)와 raw `SET … allocation_tier =`(문자열). 줄 번호 */
function findTierWrites(path: string, text: string): string[] {
  const src = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lineOf = (node: ts.Node) => src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'set' &&
      node.arguments[0] &&
      ts.isObjectLiteralExpression(node.arguments[0]) &&
      node.arguments[0].properties.some(
        (prop) =>
          (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === 'allocationTier',
      )
    )
      out.push(`${path}:${lineOf(node)} .set({ allocationTier })`);
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      RAW_TIER_SET.test(node.text)
    )
      out.push(`${path}:${lineOf(node)} SET allocation_tier`);
    node.forEachChild(visit);
  };
  visit(src);
  return out;
}

// ── 규칙 5: 잠금을 쥔 채 맞추기 ──────────────────────────────────────

/** `settleLocked(` 호출 자리(구문 트리 — 주석·문자열의 이름은 넘긴다). 줄 번호 */
function findSettleLockedCalls(path: string, text: string): string[] {
  const src = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const importedAs = importAliases(src);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && calleeName(node, importedAs) === 'settleLocked')
      out.push(`${path}:${src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1} settleLocked`);
    node.forEachChild(visit);
  };
  visit(src);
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
        'await tx.insert(this.schema.wms.stockReservations).values(row);',
        'const deep = this.$db.tables.stockReservations;',
        'await tx.update(deep).set({ status });',
        'await tx.execute(sql`DELETE FROM ${this.schema.stockReservations} WHERE id = 1`);',
        '// tx.update(wmsTables.stockReservations) 는 주석이라 넘긴다',
        'await tx.select().from(wmsTables.stockReservations);',
        'await tx.execute(sql`SELECT * FROM stock_reservations`);',
      ].join('\n');

      expect(findReservationWrites(codeWithoutComments(source))).toEqual([
        '.insert(wmsTables.stockReservations',
        '.update( wmsTables.stockReservations',
        '.delete(reservations',
        '.update(rsv',
        '.insert(this.schema.wms.stockReservations',
        '.update(deep',
        'UPDATE stock_reservations',
        'insert into "stock_reservations',
        'UPDATE ${wmsTables.stockReservations}',
        'DELETE FROM ${this.schema.stockReservations}',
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

    it('규칙 2 — 위 세 줄 창은 그 함수 안에서만 본다: 4줄 위 마커·다른 메서드의 마커는 안 먹는다', () => {
      const source = [
        'export class C {',
        '  async fourAbove(tx) {',
        '    // allocation-settle: 네 줄 위라 이 호출을 덮지 않는다',
        '    const a = 1;',
        '    const b = 2;',
        '    const c = 3;',
        "    await transitionShipments(tx, { from: ['draft'], to: 'canceled' });",
        '  }',
        '  async previous(tx) {',
        '    // allocation-settle: 이 메서드 안의 까닭',
        '  }',
        '  async next(tx) {',
        "    await transitionShipments(tx, { from: ['draft'], to: 'canceled' });",
        '  }',
        '  async inside(tx) {',
        '    const a = 1;',
        '    // allocation-settle: 같은 함수 안, 세 줄 안',
        '    const b = 2;',
        "    await transitionShipments(tx, { from: ['draft'], to: 'canceled' });",
        '  }',
        '}',
      ].join('\n');

      expect(findWiringViolations('modules/fulfillment/z.ts', source)).toEqual([
        'modules/fulfillment/z.ts:7 transitionShipments — 상자 커널을 부르고 맞추기를 지나지 않는다(마커도 없다)',
        'modules/fulfillment/z.ts:13 transitionShipments — 상자 커널을 부르고 맞추기를 지나지 않는다(마커도 없다)',
      ]);
    });

    it('규칙 2·3 — 커널을 정의하는 두 파일만 빼고, 커널 폴더의 다른 파일은 본다', () => {
      const source =
        "export async function f(tx) {\n  await transitionShipments(tx, { from: ['draft'], to: 'canceled' });\n}";

      expect(findWiringViolations('modules/fulfillment/shipment/shipment-lifecycle.ts', source)).toEqual([]);
      expect(findWiringViolations('modules/fulfillment/shipment/shipment-manifest-edit.ts', source)).toEqual([]);
      expect(findWiringViolations('modules/fulfillment/shipment/shipment-owner.ts', source)).toEqual([
        'modules/fulfillment/shipment/shipment-owner.ts:2 transitionShipments — 상자 커널을 부르고 맞추기를 지나지 않는다(마커도 없다)',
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
  async finalizes(tx) {
    await this.reservations.finalizeDispatchConsumption(shipmentId, skuIds, tx);
    await this.reservations.finalizeRecallRestoration(shipmentId, skuIds, tx);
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
        'modules/fulfillment/y.ts:11 finalizeDispatchConsumption — 판매 가능 수량을 다시 세고 배정을 맞추지 않는다(마커도 없다)',
        'modules/fulfillment/y.ts:12 finalizeRecallRestoration — 판매 가능 수량을 다시 세고 배정을 맞추지 않는다(마커도 없다)',
        'modules/fulfillment/y.ts:16 insert(fulfillmentOrderItems) — 새 항목인데 tierForNewItem 을 import 하지도 마커를 달지도 않았다',
        'modules/fulfillment/y.ts:17 insert into fulfillment_order_items — 새 항목인데 tierForNewItem 을 import 하지도 마커를 달지도 않았다',
      ]);
      expect(
        findWiringViolations(
          'modules/fulfillment/y.ts',
          `import { tierForNewItem } from '../stock-allocation/new-item-tier';\n${source}`,
        ).filter((violation) => violation.includes('새 항목')),
      ).toEqual([]);
    });
  });

  describe('규칙 4 — 순위를 바꾸는 파일은 순위 명령 하나뿐이다', () => {
    it('allocation-tier.manager.ts 밖에서 allocation_tier 를 바꾸지 않는다', () => {
      const writers = files
        .map((file) => ({ path: relOf(file), writes: findTierWrites(relOf(file), readFileSync(file, 'utf8')) }))
        .filter((entry) => entry.writes.length > 0);

      expect(writers.filter((entry) => !TIER_WRITERS[entry.path]).flatMap((entry) => entry.writes)).toEqual([]);
      // 허용 목록이 낡지 않게 — 허용한 파일은 실제로 쓴다
      expect(writers.map((entry) => entry.path).sort()).toEqual(Object.keys(TIER_WRITERS).sort());
    });

    it('규칙은 .set 의 allocationTier 키(줄임 포함)와 raw SET 을 찾고 INSERT·읽기·WHERE 비교·주석은 넘긴다', () => {
      const source = [
        'await tx.update(items).set({ allocationTier: next }).where(cond);',
        'await tx',
        '  .update(wmsTables.fulfillmentOrderItems)',
        '  .set({ updatedAt, allocationTier })',
        '  .where(cond);',
        "await tx.execute(sql`UPDATE fulfillment_order_items SET allocation_tier = 'hold'`);",
        'await tx.execute(sql`UPDATE ${items} SET updated_at = now(), allocation_tier = ${tier} WHERE id = ${id}`);',
        'await tx.insert(items).values({ allocationTier });',
        'await tx.select({ tier: items.allocationTier }).from(items);',
        "await tx.execute(sql`UPDATE shipments SET status = 'x' WHERE allocation_tier = 'hold'`);",
        "const order = sql`CASE WHEN item.allocation_tier = 'priority' THEN 1 END`;",
        '// .set({ allocationTier: x }) 는 주석이라 넘긴다',
      ].join('\n');

      expect(findTierWrites('modules/fulfillment/w.ts', source)).toEqual([
        'modules/fulfillment/w.ts:1 .set({ allocationTier })',
        'modules/fulfillment/w.ts:2 .set({ allocationTier })',
        'modules/fulfillment/w.ts:6 SET allocation_tier',
        'modules/fulfillment/w.ts:7 SET allocation_tier',
      ]);
    });
  });

  describe('규칙 5 — 잠금을 쥔 채 맞추는 settleLocked 는 맞추기·순위 명령만 부른다', () => {
    it('allocation-settler.ts·allocation-tier.manager.ts 밖에서 settleLocked 를 부르지 않는다', () => {
      const callers = files
        .map((file) => ({ path: relOf(file), calls: findSettleLockedCalls(relOf(file), readFileSync(file, 'utf8')) }))
        .filter((entry) => entry.calls.length > 0);

      expect(callers.filter((entry) => !SETTLE_LOCKED_CALLERS[entry.path]).flatMap((entry) => entry.calls)).toEqual([]);
      // 허용 목록이 낡지 않게 — 허용한 파일은 실제로 부른다
      expect(callers.map((entry) => entry.path).sort()).toEqual(Object.keys(SETTLE_LOCKED_CALLERS).sort());
    });

    it('규칙은 멤버 호출·가져온 이름의 호출을 찾고 주석·문자열·정의는 넘긴다', () => {
      const source = [
        "import { settleLocked as lockedSettle } from './x';",
        'await this.settler.settleLocked(keys, cause, locked, sp);',
        'await lockedSettle(keys, cause, locked, sp);',
        '// this.settler.settleLocked(keys) 는 주석이라 넘긴다',
        "const name = 'settleLocked(';",
        'class S { async settleLocked(keys) { return keys; } }',
      ].join('\n');

      expect(findSettleLockedCalls('modules/fulfillment/v.ts', source)).toEqual([
        'modules/fulfillment/v.ts:2 settleLocked',
        'modules/fulfillment/v.ts:3 settleLocked',
      ]);
    });
  });

  describe('규칙 6 — 상자를 미리 잠갔다는 표시는 입고 커널의 도착만 쓴다', () => {
    it('allocationBoxesLockedByCaller 를 쓰는 파일은 store·command·입고 커널뿐이다', () => {
      const users = files
        .filter((file) => /\ballocationBoxesLockedByCaller\b/.test(codeWithoutComments(readFileSync(file, 'utf8'))))
        .map(relOf);

      expect(users.filter((path) => !BOXES_LOCKED_BY_CALLER_USERS[path])).toEqual([]);
      // 허용 목록이 낡지 않게 — 허용한 파일은 실제로 쓴다
      expect([...users].sort()).toEqual(Object.keys(BOXES_LOCKED_BY_CALLER_USERS).sort());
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
