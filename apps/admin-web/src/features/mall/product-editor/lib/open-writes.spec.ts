import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';

const ROOT = join(__dirname, '..');
const SENDERS = [
  'trackWrite',
  'sendWrite',
  'sendStep',
  'sendOverOwner',
  'sendRemoval',
  'saveWith',
];
const READS = /^(get|list|read|search)/;
const BEFORE_EDITOR = ['lib/use-start-draft.ts'];

function listSources(): string[] {
  return readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).filter(
    (path) =>
      /\.tsx?$/.test(path) &&
      !/\.(spec|fixture)\.tsx?$/.test(path) &&
      !BEFORE_EDITOR.includes(path)
  );
}

function rootOf(node: ts.Expression): string {
  return ts.isPropertyAccessExpression(node)
    ? rootOf(node.expression)
    : node.getText();
}

function findUntracked(path: string, text: string): string[] {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const mutations = new Set<string>();
  const found: string[] = [];

  function collect(node: ts.Node) {
    if (
      ts.isBindingElement(node) &&
      ['mutateAsync', 'mutate'].includes(
        (node.propertyName ?? node.name).getText()
      )
    ) {
      mutations.add(node.name.getText());
    }

    ts.forEachChild(node, collect);
  }

  function isWrite(node: ts.Node): boolean {
    if (ts.isPropertyAccessExpression(node)) {
      const isClientCall =
        /^products$|Client$/.test(rootOf(node)) &&
        ts.isCallExpression(node.parent) &&
        node.parent.expression === node &&
        !READS.test(node.name.text);

      return ['mutateAsync', 'mutate'].includes(node.name.text) || isClientCall;
    }

    return (
      ts.isIdentifier(node) &&
      (mutations.has(node.text) || node.text === 'uploadFileToFileService') &&
      !ts.isBindingElement(node.parent) &&
      !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
    );
  }

  function visit(node: ts.Node, isTracked: boolean) {
    if (isWrite(node) && !isTracked) {
      found.push(`${path}: ${node.parent.getText().slice(0, 60)}`);

      return;
    }

    const isSender =
      ts.isCallExpression(node) && SENDERS.includes(node.expression.getText());

    ts.forEachChild(node, (child) =>
      visit(
        child,
        ts.isArrowFunction(child)
          ? isSender
          : isTracked && !ts.isStatement(node)
      )
    );
  }

  collect(source);
  visit(source, false);

  return found;
}

describe('상품 편집기가 보내는 요청', () => {
  it('모두 trackWrite 를 거친다', () => {
    const found = listSources().flatMap((path) =>
      findUntracked(
        relative(ROOT, join(ROOT, path)),
        readFileSync(join(ROOT, path), 'utf8')
      )
    );

    expect(found).toEqual([]);
  });

  it.each([
    'const { mutateAsync: save } = useSave(); void save(1);',
    'const save = useSave(); void save.mutateAsync(1);',
    'const save = useSave(); save.mutate(1);',
    'const save = useSave(); void sendWrite(save.mutateAsync(1));',
    'const save = useSave(); void removeDraft(draft, save.mutateAsync);',
    'const save = useSave(); void sendWrite(async () => { await wait(); await save.mutateAsync(1); });',
    'const save = useSave(); void sendWrite(() => wait().then(() => save.mutateAsync(1)));',
    'void products.versions.update(1);',
    'void uploadFileToFileService(file);',
  ])('곁에 더한 요청을 찾아낸다: %s', (text) => {
    expect(findUntracked('new.tsx', text)).toHaveLength(1);
  });

  it('거친 요청은 찾지 않는다', () => {
    expect(
      findUntracked(
        'new.tsx',
        'const { mutateAsync: save } = useSave(); void sendWrite(() => save(1)); void products.versions.getById(1);'
      )
    ).toEqual([]);
  });
});
